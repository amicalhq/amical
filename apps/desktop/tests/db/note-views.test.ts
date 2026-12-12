import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNote, deleteNote } from "../../src/db/notes";
import {
  applyGenerationResult,
  applyNoteViewPayload,
  deleteNoteView,
  getNoteView,
  isViewEdited,
  loadNoteViewBody,
  noteViewSyncPayload,
  saveNoteViewBody,
  summaryViewId,
} from "../../src/db/note-views";
import {
  noteGenerations,
  noteRecordings,
  notes,
  noteTranscripts,
  noteViews,
  syncItemState,
  type NewNoteGeneration,
} from "../../src/db/schema";
import { pauseSyncSession } from "../../src/db/sync";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { setTestDatabase } from "../setup";

describe("note views", () => {
  let database: TestDatabase;
  let noteId: string;
  let viewId: string;

  beforeEach(async () => {
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
    noteId = (await createNote({ title: "Meeting" })).id;
    viewId = summaryViewId(noteId);
    addRecording("rec_a");
  });
  afterEach(() => database.close());

  /** A recording with a final transcript. */
  const addRecording = (id: string) => {
    database.db
      .insert(noteRecordings)
      .values({
        id,
        noteId,
        processing: "local",
        startedAtMs: 1,
        tracks: ["mic"],
        audioState: "on_device",
      })
      .run();
    database.db
      .insert(noteTranscripts)
      .values({
        recordingId: id,
        rev: 1,
        origin: "local",
        state: "final",
        outcome: "ok",
        updatedAtMs: 1,
      })
      .run();
  };
  /** A run that is done, with a result that reads rec_a. */
  const addResult = (
    id: string,
    requestSeq: number,
    row: Partial<NewNoteGeneration> = {},
  ) =>
    database.db
      .insert(noteGenerations)
      .values({
        id,
        noteId,
        viewId,
        kind: "summary",
        producer: "local",
        trigger: "auto",
        language: "auto",
        requestSeq,
        inputs: { transcripts: [{ recordingId: "rec_a", rev: 1 }] },
        state: "done",
        resultContent: `result of ${id.replace("gen_", "run ")}\n`,
        resultFormat: "markdown",
        createdAtMs: requestSeq,
        completedAtMs: 1000 + requestSeq,
        ...row,
      })
      .run();
  const generation = (id: string) =>
    database.db
      .select()
      .from(noteGenerations)
      .where(eq(noteGenerations.id, id))
      .get()!;
  const view = () => getNoteView(viewId)!;
  /** The view shows the result of gen_1; edited = the user changed it. */
  const withView = (edited = false) => {
    addResult("gen_1", 1);
    expect(applyGenerationResult("gen_1")).toBe("written");
    if (edited) saveNoteViewBody(viewId, "my text\n", view().revision);
  };

  describe("a result is written into the view", () => {
    it("dismisses the result of a note that was deleted", () => {
      addResult("gen_1", 1);
      database.db.delete(notes).run();
      database.db
        .insert(syncItemState)
        .values({
          scopeType: "user",
          scopeId: "alice",
          collection: "note",
          syncId: noteId,
          acceptedSyncVersion: 3,
          acceptedPayload: null,
        })
        .run();
      expect(applyGenerationResult("gen_1")).toBe("dropped");
      expect(generation("gen_1")).toMatchObject({
        state: "dismissed",
        resultContent: null,
      });
      expect(database.db.select().from(noteViews).all()).toEqual([]);
    });

    it("keeps the result while the note is not here yet, and writes it when the note is", () => {
      addResult("gen_1", 1);
      const [note] = database.db.delete(notes).returning().all();
      expect(applyGenerationResult("gen_1")).toBe("held");
      expect(generation("gen_1")).toMatchObject({
        state: "done",
        appliedAtMs: null,
      });

      database.db.insert(notes).values(note!).run();
      expect(applyGenerationResult("gen_1")).toBe("written");
    });

    it("makes the view of the first result, and writes one result only once", () => {
      addResult("gen_1", 1);
      expect(applyGenerationResult("gen_1")).toBe("written");
      expect(view()).toMatchObject({
        id: noteId,
        noteId,
        kind: "summary",
        language: "auto",
        editMode: "sync",
        bodyFormat: "markdown",
        schemaVersion: 1,
        content: "result of run 1\n",
        generationId: "gen_1",
        createdAt: 1001,
        updatedAt: 1001,
        revision: 1,
      });
      expect(isViewEdited(view())).toBe(false);
      expect(generation("gen_1").appliedAtMs).not.toBeNull();

      saveNoteViewBody(viewId, "my text\n", 1);
      expect(applyGenerationResult("gen_1")).toBe("applied");
      expect(view().content).toBe("my text\n");
    });

    it("writes a result in the form that the editor saves, so that an open with no edit is no edit", () => {
      addResult("gen_1", 1, { resultContent: "Intro\n\n* one\n* two" });
      applyGenerationResult("gen_1");
      expect(view().content).toBe("Intro\n\n- one\n- two\n");
      expect(isViewEdited(view())).toBe(false);
    });

    it("drops a result that did not read a transcript of the note", () => {
      withView();
      addRecording("rec_b");
      addResult("gen_2", 2);
      expect(applyGenerationResult("gen_2")).toBe("dropped");
      expect(generation("gen_2").state).toBe("superseded");
      expect(view().generationId).toBe("gen_1");
    });

    it("leaves a view of a newer app version as it is", () => {
      withView();
      database.db.update(noteViews).set({ schemaVersion: 2 }).run();
      addResult("gen_2", 2);
      expect(applyGenerationResult("gen_2")).toBe("held");
      expect(view().generationId).toBe("gen_1");
      expect(loadNoteViewBody(viewId).status).toBe("blocked");
    });

    it("writes a newer result over a view with no edits, and keeps its text only for that run", () => {
      withView();
      addResult("gen_2", 2, { language: "de" });
      expect(applyGenerationResult("gen_2")).toBe("written");
      expect(view()).toMatchObject({
        content: "result of run 2\n",
        generationId: "gen_2",
        language: "de",
        createdAt: 1001,
        updatedAt: 1002,
        revision: 2,
      });
      expect(generation("gen_1").resultContent).toBeNull();
      expect(generation("gen_2").resultContent).not.toBeNull();
    });

    it("drops a result of an older request of the same producer", () => {
      addResult("gen_1", 1);
      addResult("gen_2", 2);
      expect(applyGenerationResult("gen_2")).toBe("written");
      expect(applyGenerationResult("gen_1")).toBe("dropped");
      expect(generation("gen_1").state).toBe("superseded");
      expect(view().generationId).toBe("gen_2");
    });

    it("holds a cloud result over a local summary, with any request number", () => {
      withView();
      addResult("gen_cloud", 9, { producer: "cloud" });
      expect(applyGenerationResult("gen_cloud")).toBe("held");
      expect(generation("gen_cloud").state).toBe("done");
      expect(view().generationId).toBe("gen_1");
    });

    it("takes a local result as newer than a cloud summary, with any request number", () => {
      addResult("gen_cloud", 9, { producer: "cloud" });
      expect(applyGenerationResult("gen_cloud")).toBe("written");
      addResult("gen_local", 1);
      expect(applyGenerationResult("gen_local")).toBe("written");
      expect(view().generationId).toBe("gen_local");
    });

    it("does not know the run of the view: holds an automatic cloud result, and takes any other as an edit to confirm", () => {
      withView();
      database.db.delete(noteGenerations).run();
      addResult("gen_cloud", 1, { producer: "cloud" });
      expect(applyGenerationResult("gen_cloud", { confirmed: true })).toBe(
        "held",
      );

      // The text has no edit, but that cannot be known without the run.
      addResult("gen_local", 1, { trigger: "regenerate" });
      expect(applyGenerationResult("gen_local")).toBe("held");
      expect(applyGenerationResult("gen_local", { confirmed: true })).toBe(
        "written",
      );
    });

    it("holds an automatic result over edits until the user takes it", () => {
      withView(true);
      addResult("gen_2", 2, { trigger: "update" });
      expect(applyGenerationResult("gen_2")).toBe("held");
      expect(view().content).toBe("my text\n");
      expect(generation("gen_2")).toMatchObject({
        state: "done",
        appliedAtMs: null,
      });

      expect(applyGenerationResult("gen_2", { confirmed: true })).toBe(
        "written",
      );
      expect(view().content).toBe("result of run 2\n");
      expect(isViewEdited(view())).toBe(false);
    });

    it("writes a result that the user asked for over edits only when confirmed", () => {
      withView(true);
      addResult("gen_2", 2, { trigger: "regenerate" });
      expect(applyGenerationResult("gen_2")).toBe("held");
      expect(view().content).toBe("my text\n");
      expect(applyGenerationResult("gen_2", { confirmed: true })).toBe(
        "written",
      );
      expect(view().content).toBe("result of run 2\n");
    });
  });

  it("keeps the text of the user when a result was written under it, and makes the result wait", () => {
    withView();
    // The editor loaded the view, and holds text that it has not saved yet.
    const body = loadNoteViewBody(viewId);
    if (body.status !== "ready") throw new Error("not ready");
    addResult("gen_2", 2, { trigger: "update" });
    expect(applyGenerationResult("gen_2")).toBe("written");

    expect(
      saveNoteViewBody(
        viewId,
        "typed over the old text\n",
        body.remoteVersion,
        body.origin?.generationId,
      ),
    ).toEqual({ status: "saved", remoteVersion: 3 });
    expect(view()).toMatchObject({
      content: "typed over the old text\n",
      generationId: "gen_1",
    });
    expect(isViewEdited(view())).toBe(true);
    // "Update available": the result is still there for the user to take.
    expect(generation("gen_2")).toMatchObject({
      state: "done",
      appliedAtMs: null,
      resultContent: "result of run 2\n",
    });
    expect(applyGenerationResult("gen_2")).toBe("held");
    expect(applyGenerationResult("gen_2", { confirmed: true })).toBe("written");
    expect(view().content).toBe("result of run 2\n");
  });

  it("an edit back to the result is no edit", () => {
    withView(true);
    expect(isViewEdited(view())).toBe(true);
    saveNoteViewBody(viewId, "result of run 1\n", view().revision);
    expect(isViewEdited(view())).toBe(false);
  });

  it("deletes the view with its open runs and its waiting results", () => {
    withView(true);
    addRecording("rec_b");
    const inputs = { transcripts: [{ recordingId: "rec_b", rev: 1 }] };
    addResult("gen_open", 2, { state: "running", inputs });
    addResult("gen_waiting", 3);

    expect(deleteNoteView(viewId)).toEqual(["gen_open"]);
    expect(getNoteView(viewId)).toBeNull();
    expect(loadNoteViewBody(viewId).status).toBe("deleted");
    expect(generation("gen_open").state).toBe("dismissed");
    expect(generation("gen_waiting").state).toBe("dismissed");
    // No automatic run starts for the recording of the run that was open.
    const recordings = database.db.select().from(noteRecordings).all();
    expect(
      recordings.find(({ id }) => id === "rec_b")!.summarizedAtMs,
    ).not.toBeNull();
  });

  it("deletes the view and the runs of a note with the note", async () => {
    withView();
    addResult("gen_2", 2, { state: "running" });
    await deleteNote(noteId);
    expect(database.db.select().from(noteViews).all()).toEqual([]);
    expect(database.db.select().from(noteGenerations).all()).toEqual([]);
  });

  it("gives the same row after the way to the sync form and back", () => {
    withView(true);
    database.db
      .update(noteViews)
      .set({ extra: { pinned: true, later: { a: 1 } } })
      .run();
    const row = view();
    const payload = noteViewSyncPayload(row);
    expect(payload).toMatchObject({
      id: viewId,
      noteId,
      body: { format: "markdown", content: "my text\n" },
      generationId: "gen_1",
      pinned: true,
    });

    // Over the same row: only the revision moves.
    applyNoteViewPayload(database.db, payload);
    expect(view()).toEqual({ ...row, revision: row.revision + 1 });

    // On a device that never had the view: the result is not known there.
    database.db.delete(noteViews).run();
    database.db.update(noteGenerations).set({ appliedAtMs: null }).run();
    applyNoteViewPayload(database.db, payload);
    expect(view()).toEqual({ ...row, generatedSha256: null, revision: 1 });
    expect(noteViewSyncPayload(view())).toEqual(payload);
    // The result of that run does not wait any more.
    expect(generation("gen_1").appliedAtMs).not.toBeNull();
  });
});
