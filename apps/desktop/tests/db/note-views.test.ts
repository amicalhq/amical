import { NoteViewPayloadSchema } from "@amical/api-contracts/apps/v1";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNote, deleteNote } from "../../src/db/notes";
import {
  applyGenerationResult,
  applyNoteViewPayload,
  deleteNoteView,
  getNoteView,
  loadNoteViewBody,
  noteViewSyncPayload,
  saveNoteViewBody,
  summaryViewId,
  userChangeOf,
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
import {
  applyPullPages,
  beginUserSyncSession,
  pauseSyncSession,
} from "../../src/db/sync";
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
  const addRecording = (
    id: string,
    processing: "local" | "cloud" = "local",
    audioState = "on_device",
  ) => {
    database.db
      .insert(noteRecordings)
      .values({
        id,
        noteId,
        processing,
        startedAtMs: 1,
        tracks: ["mic"],
        audioState,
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
  /** A run that is done, and whose result is not in the view yet. */
  const addResult = (
    id: string,
    order: number,
    row: Partial<NewNoteGeneration> = {},
  ) =>
    database.db
      .insert(noteGenerations)
      .values({
        id,
        noteId,
        viewId,
        producer: "local",
        trigger: "auto",
        language: "auto",
        inputs: { transcripts: [{ recordingId: "rec_a", rev: 1 }] },
        state: "done",
        resultContent: `result of ${id.replace("gen_", "run ")}\n`,
        createdAtMs: order,
        completedAtMs: 1000 + order,
        ...row,
      })
      .run();
  const generation = (id: string) =>
    database.db
      .select()
      .from(noteGenerations)
      .where(eq(noteGenerations.id, id))
      .get()!;
  const apply = (id: string) => applyGenerationResult(generation(id));
  const view = () => getNoteView(viewId)!;
  const edited = () => userChangeOf(viewId) === "edited";
  /** The view shows the result of gen_1; withEdit = the user changed it. */
  const withView = (withEdit = false) => {
    addResult("gen_1", 1);
    expect(apply("gen_1")).toBe("written");
    if (withEdit) saveNoteViewBody(viewId, "my text\n");
  };

  describe("a result is written into the view", () => {
    it("waits while the note is not here, and is written when the note is", () => {
      addResult("gen_1", 1);
      const [note] = database.db.delete(notes).returning().all();
      expect(apply("gen_1")).toBe("waiting");
      expect(generation("gen_1")).toMatchObject({
        state: "done",
        appliedAtMs: null,
      });

      database.db.insert(notes).values(note!).run();
      expect(apply("gen_1")).toBe("written");
    });

    it("makes the view of the first result", () => {
      addResult("gen_1", 1);
      expect(apply("gen_1")).toBe("written");
      expect(view()).toMatchObject({
        id: `${noteId}.summary`,
        noteId,
        language: "auto",
        bodyFormat: "markdown",
        schemaVersion: 1,
        content: "result of run 1\n",
        // Only a run of the server goes into the sync form.
        generationId: null,
        localGenerationId: "gen_1",
        createdAt: 1001,
        updatedAt: 1001,
        revision: 1,
      });
      expect(edited()).toBe(false);
      expect(generation("gen_1").appliedAtMs).not.toBeNull();
    });

    it("has the form that the editor saves, so that an open with no edit is no edit", () => {
      addResult("gen_1", 1, { resultContent: "Intro\n\n* one\n* two" });
      apply("gen_1");
      expect(view().content).toBe("Intro\n\n- one\n- two\n");
      expect(edited()).toBe(false);
    });

    it("replaces a view with no edits, and keeps the text only of the run that the view shows", () => {
      withView();
      addResult("gen_2", 2, { language: "de" });
      expect(apply("gen_2")).toBe("written");
      expect(view()).toMatchObject({
        content: "result of run 2\n",
        localGenerationId: "gen_2",
        language: "de",
        createdAt: 1001,
        updatedAt: 1002,
        revision: 2,
      });
      expect(generation("gen_1").resultContent).toBeNull();
      expect(generation("gen_2").resultContent).not.toBeNull();
    });

    it("leaves a view with edits as it is", () => {
      withView(true);
      addResult("gen_2", 2);
      expect(apply("gen_2")).toBe("dropped");
      expect(view().content).toBe("my text\n");
      expect(generation("gen_2")).toMatchObject({
        state: "superseded",
        resultContent: null,
      });
    });

    it("replaces the edits that the user agreed to replace, and no later ones", () => {
      withView(true);
      const replacesRevision = view().revision;
      addResult("gen_2", 2, { trigger: "user", replacesRevision });
      expect(apply("gen_2")).toBe("written");
      expect(view().content).toBe("result of run 2\n");

      saveNoteViewBody(viewId, "my text\n");
      addResult("gen_3", 3, {
        trigger: "user",
        replacesRevision: view().revision,
      });
      saveNoteViewBody(viewId, "my newer text\n");
      expect(apply("gen_3")).toBe("dropped");
      expect(view().content).toBe("my newer text\n");
    });

    it("leaves a view that this app cannot write as it is", () => {
      withView();
      database.db.update(noteViews).set({ schemaVersion: 2 }).run();
      addResult("gen_2", 2, {
        trigger: "user",
        replacesRevision: view().revision,
      });
      expect(apply("gen_2")).toBe("dropped");
      expect(view().localGenerationId).toBe("gen_1");
      expect(loadNoteViewBody(viewId).status).toBe("blocked");
    });
  });

  it("keeps the text of the user when a result was written while the editor held text", () => {
    withView();
    addResult("gen_2", 2);
    expect(apply("gen_2")).toBe("written");

    saveNoteViewBody(viewId, "typed over the old text\n");
    expect(view().content).toBe("typed over the old text\n");
    expect(edited()).toBe(true);
  });

  it("an edit back to the result is no edit", () => {
    withView(true);
    expect(edited()).toBe(true);
    saveNoteViewBody(viewId, "result of run 1\n");
    expect(edited()).toBe(false);
  });

  it("a text that is too long to sync can still be edited", () => {
    withView();
    saveNoteViewBody(viewId, "a".repeat(200_000));
    expect(loadNoteViewBody(viewId).status).toBe("ready");
  });

  it("a deleted view is written again only for the user", () => {
    withView();
    deleteNoteView(viewId);
    expect(loadNoteViewBody(viewId).status).toBe("deleted");
    addResult("gen_2", 2);
    expect(apply("gen_2")).toBe("dropped");
    addResult("gen_3", 3, { trigger: "user" });
    expect(apply("gen_3")).toBe("written");
  });

  it("deletes the view and the runs of a note with the note", async () => {
    withView();
    addResult("gen_2", 2, { state: "running" });
    await deleteNote(noteId);
    expect(database.db.select().from(noteViews).all()).toEqual([]);
    expect(database.db.select().from(noteGenerations).all()).toEqual([]);
  });

  describe("the sync form", () => {
    it("is what the server accepts, and gives the same row back", () => {
      withView(true);
      const row = view();
      const payload = noteViewSyncPayload(row);
      expect(NoteViewPayloadSchema.parse(payload)).toEqual(payload);

      // The same text, for example after an upload, is no new revision.
      applyNoteViewPayload(database.db, viewId, payload);
      expect(view()).toEqual(row);
      applyNoteViewPayload(database.db, viewId, {
        ...payload,
        body: { format: "markdown", content: "from another device\n" },
      });
      expect(view().revision).toBe(row.revision + 1);

      // On a device that never had the view. Its run is not known there.
      database.db.delete(noteViews).run();
      applyNoteViewPayload(database.db, viewId, payload);
      expect(view()).toEqual({ ...row, localGenerationId: null, revision: 1 });
      expect(edited()).toBe(true);
    });

    it("replaces a local summary with one of the server, which counts as edited", () => {
      withView();
      applyNoteViewPayload(database.db, viewId, {
        ...noteViewSyncPayload(view()),
        generationId: "90909090-9090-4090-9090-909090909090",
      });
      expect(view().localGenerationId).toBeNull();
    });

    it("is hidden until its note comes, and is dropped when its note is deleted here", () => {
      withView();
      const payload = noteViewSyncPayload(view());
      const [note] = database.db.delete(notes).returning().all();
      database.db.delete(noteViews).run();
      applyNoteViewPayload(database.db, viewId, payload);
      expect(getNoteView(viewId)).toBeNull();
      database.db.insert(notes).values(note!).run();
      expect(view().content).toBe(payload.body.content);

      database.db.delete(notes).run();
      database.db.delete(noteViews).run();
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
      applyNoteViewPayload(database.db, viewId, payload);
      expect(database.db.select().from(noteViews).all()).toEqual([]);
    });
  });

  it("goes with a note that was deleted on another device, and so do the recordings that the server had", async () => {
    const fence = await beginUserSyncSession("alice");
    database.db.update(notes).set({ accountId: "alice" }).run();
    withView(true);
    addRecording("rec_uploaded", "cloud", "uploaded");
    addRecording("rec_uploading", "cloud");

    await applyPullPages(fence, [
      {
        collection: "note",
        items: [
          { collection: "note", syncId: noteId, syncVersion: 5, payload: null },
        ],
        cursor: 5,
      },
    ]);
    expect(database.db.select().from(notes).all()).toEqual([]);
    expect(database.db.select().from(noteViews).all()).toEqual([]);
    expect(database.db.select().from(noteGenerations).all()).toEqual([]);
    // rec_a exists only here; the server answers for the one that uploads.
    const left = ["rec_a", "rec_uploading"];
    expect(
      database.db
        .select()
        .from(noteRecordings)
        .all()
        .map(({ id }) => id),
    ).toEqual(left);
    expect(
      database.db
        .select()
        .from(noteTranscripts)
        .all()
        .map(({ recordingId }) => recordingId),
    ).toEqual(left);
  });
});
