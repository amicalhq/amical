import { NoteViewPayloadSchema } from "@amical/api-contracts/apps/v1";
import { eq, ne } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  deleteCloudNoteRecordings,
  getNoteRecording,
  setNoteRecordingAudioState,
  setNoteRecordingCaptureEnded,
} from "../../src/db/note-recordings";
import { createNote, deleteNote, updateNote } from "../../src/db/notes";
import {
  applyGenerationResult,
  deleteNoteView,
  getNoteView,
  loadNoteViewBody,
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
  type NewNoteGeneration,
} from "../../src/db/schema";
import { noteViewSyncPayload } from "../../src/db/settings-sync/note-views";
import {
  adoptVisibleRows,
  applyPullPages,
  applyPushResults,
  beginUserSyncSession,
  capturePushHeads,
  pauseSyncSession,
  type PullCollectionPage,
  type SyncContext,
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
        generationId: null,
        createdAt: 1001,
        updatedAt: 1001,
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
      const { revision } = view();
      addResult("gen_2", 2, { language: "de" });
      expect(apply("gen_2")).toBe("written");
      expect(view()).toMatchObject({
        content: "result of run 2\n",
        language: "de",
        createdAt: 1001,
        updatedAt: 1002,
        revision: revision + 1,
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
      expect(view().content).toBe("result of run 1\n");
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

  describe("sync", () => {
    const RUN = "90909090-9090-4090-9090-909090909090";
    let fence: SyncContext;

    beforeEach(async () => {
      fence = await beginUserSyncSession("alice");
      database.db.update(notes).set({ accountId: "alice" }).run();
    });

    /** The waiting uploads of views, as the server gets them. */
    const capture = async () =>
      (await capturePushHeads(fence, undefined, ["note_view"])).heads;
    const payloads = async () =>
      (await capture()).map(({ headPayload }) => headPayload);
    type Payload = ReturnType<typeof noteViewSyncPayload>;
    const remote = (content: string, generationId: string | null = null) => ({
      ...noteViewSyncPayload(view()),
      body: { format: "markdown" as const, content },
      generationId,
    });
    /** The server has the waiting change. */
    const upload = async (syncVersion: number) => {
      const heads = await capture();
      expect(heads).toHaveLength(1);
      await applyPushResults(fence, heads, [
        { syncId: viewId, status: "ok", applied: true, syncVersion },
      ]);
    };
    const pullItems = (...items: PullCollectionPage["items"]) =>
      applyPullPages(
        fence,
        (["note", "note_view"] as const).map((collection) => ({
          collection,
          items: items.filter((item) => item.collection === collection),
          cursor: 100,
        })),
      );
    const viewItem = (syncVersion: number, payload: Payload | null) => ({
      collection: "note_view" as const,
      syncId: viewId,
      syncVersion,
      payload,
    });
    const deletedNote = (syncVersion: number) => ({
      collection: "note" as const,
      syncId: noteId,
      syncVersion,
      payload: null,
    });
    const liveNote = (syncVersion: number) => ({
      ...deletedNote(syncVersion),
      payload: {
        schemaVersion: 1 as const,
        title: "Renamed",
        icon: null,
        body: { format: "markdown" as const, content: "" },
        createdAtMs: 1,
        updatedAtMs: 2,
      },
    });
    /** The version that an editor has which opens now. */
    const editorBase = () => {
      const body = loadNoteViewBody(viewId);
      return body.status === "ready" ? body.remoteVersion : undefined;
    };
    /** A change of another device, or of the server. */
    const pull = (syncVersion: number, payload: Payload | null) =>
      pullItems(viewItem(syncVersion, payload));
    const copies = () =>
      database.db
        .select()
        .from(notes)
        .where(ne(notes.id, noteId))
        .all()
        .map(({ title, content }) => [title, content]);

    /** The view is on the server, at version 5. */
    const withUploadedView = async () => {
      addResult("gen_1", 1, { accountId: "alice" });
      apply("gen_1");
      await upload(5);
    };

    it("uploads a result, an edit and a delete, and an upload is no new revision", async () => {
      addResult("gen_1", 1, { accountId: "alice" });
      apply("gen_1");
      const [payload] = await payloads();
      expect(NoteViewPayloadSchema.parse(payload)).toEqual(payload);
      expect(payload).toEqual({
        schemaVersion: 1,
        language: "auto",
        body: { format: "markdown", content: "result of run 1\n" },
        generationId: null,
        createdAtMs: 1001,
        updatedAtMs: 1001,
      });
      const row = view();
      await upload(5);
      expect(view()).toEqual(row);

      saveNoteViewBody(viewId, "my text\n");
      expect(await payloads()).toMatchObject([
        { body: { content: "my text\n" } },
      ]);
      await upload(6);

      deleteNoteView(viewId);
      expect(await payloads()).toEqual([null]);
    });

    it("a summary from before the sign-in uploads together with its note", async () => {
      database.db.update(notes).set({ accountId: null }).run();
      addResult("gen_1", 1, { accountId: "alice" });
      apply("gen_1");
      expect(await payloads()).toEqual([]);
      await adoptVisibleRows(fence);
      expect(await payloads()).toHaveLength(1);
      expect(view().accountId).toBe("alice");
    });

    it("keeps a text that is too long, and uploads it again after an edit", async () => {
      await withUploadedView();
      saveNoteViewBody(viewId, "a".repeat(200_000));
      expect(await payloads()).toEqual([]);
      expect(view().content).toHaveLength(200_000);
      saveNoteViewBody(viewId, "short\n");
      expect(await payloads()).toHaveLength(1);
    });

    it("takes the text of another device, which counts as edited", async () => {
      await withUploadedView();
      const { revision } = view();
      await pull(6, remote("from another device\n"));
      expect(view()).toMatchObject({
        content: "from another device\n",
        revision: revision + 1,
      });
      expect(edited()).toBe(true);
    });

    it("is hidden until its note comes", async () => {
      await withUploadedView();
      const payload = remote("from another device\n");
      const [note] = database.db.delete(notes).returning().all();
      database.db.delete(noteViews).run();
      await pull(6, payload);
      expect(getNoteView(viewId)).toBeNull();
      database.db.insert(notes).values(note!).run();
      expect(view().content).toBe("from another device\n");
    });

    it("goes with its note, also with an edit, and also if one pull has both", async () => {
      await withUploadedView();
      const payload = remote("from another device\n");
      saveNoteViewBody(viewId, "my text\n");
      await pullItems(deletedNote(6));
      expect(database.db.select().from(noteViews).all()).toEqual([]);
      expect(await payloads()).toEqual([]);
      await pullItems(deletedNote(7), viewItem(7, payload));
      expect(database.db.select().from(noteViews).all()).toEqual([]);
      expect(copies()).toEqual([]);
    });

    it("an edit that loses is not kept when the note is deleted here", async () => {
      await withUploadedView();
      const payload = remote("from another device\n");
      saveNoteViewBody(viewId, "my text\n");
      await deleteNote(noteId);
      await pull(6, payload);
      expect(copies()).toEqual([]);
    });

    it("keeps an edit that lost as a note, but not a result that nobody edited", async () => {
      await withUploadedView();
      addResult("gen_2", 2, { accountId: "alice" });
      apply("gen_2");
      await pull(6, remote("from another device\n"));
      expect(view().content).toBe("from another device\n");
      expect(copies()).toEqual([]);

      saveNoteViewBody(viewId, "my text\n");
      await pull(7, { ...remote("my text\n"), updatedAtMs: 5 });
      expect(copies()).toEqual([]);

      saveNoteViewBody(viewId, "my new text\n");
      await pull(8, remote("newer\n"));
      expect(view().content).toBe("newer\n");
      expect(copies()).toEqual([["Meeting (conflict copy)", "my new text\n"]]);
    });

    it("keeps a text of another device that the open editor writes over", async () => {
      await withUploadedView();
      const base = editorBase();
      await pull(6, remote("from another device\n"));

      const saved = saveNoteViewBody(viewId, "typed\n", base);
      expect(saved).toMatchObject({ madeCopy: true });
      expect(view().content).toBe("typed\n");
      const copy = ["Meeting (conflict copy)", "from another device\n"];
      expect(copies()).toEqual([copy]);

      const next = saved.status === "saved" ? saved.remoteVersion : undefined;
      saveNoteViewBody(viewId, "typed more\n", next);
      await upload(7);
      saveNoteViewBody(viewId, "and more\n", next);
      expect(copies()).toEqual([copy]);
    });

    it("stays after a delete on another device only with an edit, or if the user asked for it", async () => {
      await withUploadedView();
      saveNoteViewBody(viewId, "my text\n");
      await pull(6, null);
      expect(view().content).toBe("my text\n");
      expect(await capture()).toMatchObject([{ headExpectedSyncVersion: 6 }]);
      expect(copies()).toEqual([]);
      await upload(7);

      const byUser = { accountId: "alice", trigger: "user" };
      const replacesRevision = view().revision;
      addResult("gen_2", 2, { ...byUser, replacesRevision });
      apply("gen_2");
      await pull(8, null);
      expect(view().content).toBe("result of run 2\n");
      expect(edited()).toBe(false);
      await upload(9);

      addResult("gen_3", 3, { accountId: "alice" });
      apply("gen_3");
      await pull(10, null);
      expect(getNoteView(viewId)).toBeNull();
      expect(userChangeOf(viewId)).toBe("deleted");
      expect(await payloads()).toEqual([]);
    });

    it("is not written by itself after a delete on another device", async () => {
      await pull(5, null);
      addResult("gen_1", 1);
      expect(apply("gen_1")).toBe("dropped");
    });

    it("a delete also deletes a new result of the server, but no other text", async () => {
      await withUploadedView();
      const result = remote("a new result\n", RUN);
      const editedResult = remote("an edit\n", RUN);
      const madeOnDevice = remote("made on a device\n");

      deleteNoteView(viewId);
      await pull(6, result);
      expect(getNoteView(viewId)).toBeNull();
      expect(await capture()).toMatchObject([
        { headPayload: null, headExpectedSyncVersion: 6 },
      ]);
      await upload(7);

      await pull(8, result);
      deleteNoteView(viewId);
      await pull(9, editedResult);
      expect(view().content).toBe("an edit\n");

      deleteNoteView(viewId);
      await pull(10, madeOnDevice);
      expect(view().content).toBe("made on a device\n");
      expect(await payloads()).toEqual([]);
    });

    it("comes back with its note when the delete of the note loses", async () => {
      await withUploadedView();
      await deleteNote(noteId);
      expect(getNoteView(viewId)).toBeNull();
      await pullItems(liveNote(6));
      expect(view().content).toBe("result of run 1\n");

      await deleteNote(noteId);
      const { heads } = await capturePushHeads(fence, undefined, ["note"]);
      await applyPushResults(fence, heads, [
        { syncId: noteId, status: "ok", applied: true, syncVersion: 7 },
      ]);
      expect(database.db.select().from(noteViews).all()).toEqual([]);
    });

    it("comes back with the newest text when the delete of the note loses later", async () => {
      await withUploadedView();
      const payload = remote("from another device\n");
      await deleteNote(noteId);
      await pull(6, payload);
      expect(getNoteView(viewId)).toBeNull();
      await pullItems(liveNote(7));
      expect(view().content).toBe("from another device\n");
    });

    it("keeps the text of the open editor when another device deletes the view", async () => {
      await withUploadedView();
      const base = editorBase();
      await pull(6, null);
      expect(saveNoteViewBody(viewId, "typed\n", base).status).toBe("saved");
      expect(view().content).toBe("typed\n");
      expect(await capture()).toMatchObject([
        {
          headPayload: { body: { content: "typed\n" } },
          headExpectedSyncVersion: 6,
        },
      ]);

      // A delete on this device is not undone by a late save.
      deleteNoteView(viewId);
      expect(saveNoteViewBody(viewId, "late\n", base).status).toBe("deleted");
    });

    it("keeps no copy of the own text when the editor goes on after a lost upload", async () => {
      await withUploadedView();
      saveNoteViewBody(viewId, "typed\n");
      const base = editorBase();
      await pull(6, null);
      saveNoteViewBody(viewId, "typed more\n", base);
      expect(view().content).toBe("typed more\n");
      expect(copies()).toEqual([]);
    });

    it("an agreement to replace edits does not count for a view that was made again", async () => {
      await withUploadedView();
      saveNoteViewBody(viewId, "my text\n");
      await upload(6);
      const replacesRevision = view().revision;
      const payload = remote("a new one of another device\n");
      await pull(7, null);
      await pull(8, payload);
      addResult("gen_2", 2, {
        accountId: "alice",
        trigger: "user",
        replacesRevision,
      });
      for (let edit = 0; edit < 3; edit++) {
        expect(view().revision).not.toBe(replacesRevision);
        saveNoteViewBody(viewId, `edit ${edit}\n`);
      }
      expect(apply("gen_2")).toBe("dropped");
    });

    it("uploads the edits of a view that had no account when the download came", async () => {
      database.db.update(notes).set({ accountId: null }).run();
      withView();
      const payload = remote("from another device\n");
      await pull(5, payload);
      saveNoteViewBody(viewId, "my text\n");
      expect(await payloads()).toHaveLength(1);
    });

    it("takes a delete with an older version when the server refuses an edit", async () => {
      await withUploadedView();
      saveNoteViewBody(viewId, "my text\n");
      await upload(8);
      saveNoteViewBody(viewId, "my new text\n");
      await applyPushResults(fence, await capture(), [
        {
          syncId: viewId,
          status: "conflict",
          reason: "version_conflict",
          canonical: viewItem(7, null),
        },
      ]);
      expect(await capture()).toMatchObject([{ headExpectedSyncVersion: 7 }]);
    });

    it("is uploaded as a new item when its note was deleted and came back", async () => {
      await withUploadedView();
      saveNoteViewBody(viewId, "my text\n");
      await applyPushResults(fence, await capture(), [
        {
          syncId: viewId,
          status: "conflict",
          reason: "version_conflict",
          canonical: null,
        },
      ]);
      expect(view().content).toBe("my text\n");
      expect(await capture()).toMatchObject([
        {
          headPayload: { body: { content: "my text\n" } },
          headExpectedSyncVersion: null,
        },
      ]);
    });
  });

  describe("a note that another device deleted", () => {
    let noteFence: SyncContext;
    const recordings = () =>
      database.db
        .select()
        .from(noteRecordings)
        .all()
        .map(({ id, audioState }) => [id, audioState]);

    beforeEach(async () => {
      noteFence = await beginUserSyncSession("alice");
      database.db.update(notes).set({ accountId: "alice" }).run();
      withView(true);
      addRecording("rec_cloud", "cloud", "uploaded");
    });

    it("takes its views and transcripts with it, and marks its recordings", async () => {
      await applyPullPages(noteFence, [
        {
          collection: "note",
          items: [
            {
              collection: "note",
              syncId: noteId,
              syncVersion: 5,
              payload: null,
            },
          ],
          cursor: 5,
        },
      ]);
      for (const table of [notes, noteViews, noteGenerations, noteTranscripts])
        expect(database.db.select().from(table).all()).toEqual([]);
      expect(recordings()).toEqual([
        ["rec_a", "removed"],
        ["rec_cloud", "removed"],
      ]);
      expect(getNoteRecording("rec_a")).toBeNull();
      // What ends later changes nothing, and a sign-out neither.
      deleteCloudNoteRecordings(database.db);
      setNoteRecordingAudioState("rec_cloud", "uploaded");
      setNoteRecordingCaptureEnded("rec_a", {
        durationMs: 1,
        audioDeleteAfterMs: null,
        pauses: [],
      });
      expect(recordings().map(([, state]) => state)).toEqual([
        "removed",
        "removed",
      ]);
    });

    it("keeps its recordings when the server only does not have the note", async () => {
      const upload = async () =>
        (await capturePushHeads(noteFence, undefined, ["note"])).heads;
      await updateNote(noteId, { title: "Renamed" });
      await applyPushResults(noteFence, await upload(), [
        { syncId: noteId, status: "ok", applied: true, syncVersion: 5 },
      ]);
      await updateNote(noteId, { title: "Again" });
      await applyPushResults(noteFence, await upload(), [
        {
          syncId: noteId,
          status: "conflict",
          reason: "version_conflict",
          canonical: null,
        },
      ]);
      expect(recordings()).toEqual([
        ["rec_a", "on_device"],
        ["rec_cloud", "uploaded"],
      ]);
    });
  });
});
