import {
  NoteViewPayloadSchema,
  type NoteViewPayload,
} from "@amical/api-contracts/apps/v1";
import { NOTE_DOC_FORMAT, noteDocToMarkdown } from "@amical/note-doc";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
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
import type { NoteDocState } from "../../src/notes/types";
import { addText, docOf, markdownOf, readyBody } from "../helpers/note-docs";
import { typeView } from "../helpers/type-note";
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
  const open = () => readyBody(loadNoteViewBody(viewId));
  const type = (text: string) => typeView(viewId, text);
  /** The view shows the result of gen_1; withEdit = the user changed it. */
  const withView = (withEdit = false) => {
    addResult("gen_1", 1);
    expect(apply("gen_1")).toBe("written");
    if (withEdit) type("my text\n");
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
        content: "result of run 1\n",
        generationId: null,
        createdAt: 1001,
      });
      expect(markdownOf(open())).toBe("result of run 1\n");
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

      type("my text\n");
      addResult("gen_3", 3, {
        trigger: "user",
        replacesRevision: view().revision,
      });
      type("my newer text\n");
      expect(apply("gen_3")).toBe("dropped");
      expect(view().content).toBe("my newer text\n");
    });

    it("leaves a view that this app cannot write as it is", () => {
      withView();
      database.db
        .update(noteViews)
        .set({ format: NOTE_DOC_FORMAT + 1 })
        .run();
      addResult("gen_2", 2, {
        trigger: "user",
        replacesRevision: view().revision,
      });
      expect(apply("gen_2")).toBe("dropped");
      expect(view().content).toBe("result of run 1\n");
      expect(open().isReadOnly).toBe(true);
      expect(markdownOf(open())).toBe("result of run 1\n");
      type("Refused\n");
      expect(view().content).toBe("result of run 1\n");
    });
  });

  it("merges the edits of two editors, but not into a new result", () => {
    withView();
    const [first, second] = [open(), open()];
    saveNoteViewBody(viewId, addText(first, "First window"));
    saveNoteViewBody(viewId, addText(second, "Second window"));
    expect(view().content).toContain("First window");
    expect(view().content).toContain("Second window");

    addResult("gen_2", 2, {
      trigger: "user",
      replacesRevision: view().revision,
    });
    expect(apply("gen_2")).toBe("written");
    saveNoteViewBody(viewId, addText(first, "Late"));
    expect(view().content).toBe("result of run 2\n");
  });

  it("an edit back to the result is no edit", () => {
    withView(true);
    expect(edited()).toBe(true);
    type("result of run 1\n");
    expect(edited()).toBe(false);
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
    let fence: SyncContext;

    beforeEach(async () => {
      fence = await beginUserSyncSession("alice");
      database.db.update(notes).set({ accountId: "alice" }).run();
    });

    /** The waiting uploads of views, as the server gets them. */
    const capture = async () =>
      (await capturePushHeads(fence, undefined, ["note_view"])).heads;
    const payloads = async () =>
      (await capture()).map(
        ({ headPayload }) => headPayload as NoteViewPayload | null,
      );
    /** The Markdown of the waiting upload. */
    const uploadText = async () => {
      const [payload] = await payloads();
      return noteDocToMarkdown(Buffer.from(payload!.doc.state, "base64"));
    };
    type Item = PullCollectionPage["items"][number];
    /** The server has the waiting change. */
    const upload = async (syncVersion: number, canonical?: Item) => {
      const heads = await capture();
      expect(heads).toHaveLength(1);
      await applyPushResults(fence, heads, [
        { syncId: viewId, status: "ok", applied: true, syncVersion, canonical },
      ]);
    };
    const pull = (...items: Item[]) =>
      applyPullPages(
        fence,
        (["note", "note_view"] as const).map((collection) => ({
          collection,
          items: items.filter((item) => item.collection === collection),
          cursor: 100,
        })),
      );
    const viewItem = (syncVersion: number, doc: NoteDocState | null) => ({
      collection: "note_view" as const,
      syncId: viewId,
      syncVersion,
      payload: doc && {
        doc: {
          docId: doc.docId,
          format: NOTE_DOC_FORMAT,
          state: Buffer.from(doc.state).toString("base64"),
        },
        language: "auto",
        body: { format: "markdown", content: noteDocToMarkdown(doc.state) },
        generationId: null,
        createdAtMs: 1,
        updatedAtMs: 2,
      },
    });
    const deletedNote = (syncVersion: number) => ({
      collection: "note" as const,
      syncId: noteId,
      syncVersion,
      payload: null,
    });
    const allViews = () => database.db.select().from(noteViews).all();

    /** The view is on the server, at version 5. */
    const withUploadedView = async () => {
      addResult("gen_1", 1, { accountId: "alice" });
      apply("gen_1");
      await upload(5);
      return open();
    };
    const addUserResult = (id: string, order: number) => {
      addResult(id, order, {
        accountId: "alice",
        trigger: "user",
        replacesRevision: getNoteView(viewId)?.revision,
      });
      expect(apply(id)).toBe("written");
    };

    it("uploads a result, an edit and a delete, and an upload is no new revision", async () => {
      addResult("gen_1", 1, { accountId: "alice" });
      apply("gen_1");
      const [payload] = await payloads();
      expect(NoteViewPayloadSchema.parse(payload)).toEqual(payload);
      expect(payload).toMatchObject({ language: "auto", createdAtMs: 1001 });
      expect(await uploadText()).toBe("result of run 1\n");
      const row = view();
      await upload(5);
      expect(view()).toEqual(row);

      // An edit changes the document. A new result is another document.
      type("my text\n");
      expect(await uploadText()).toBe("my text\n");
      const [edit] = await payloads();
      expect(edit!.doc.docId).toBe(payload!.doc.docId);
      await upload(6);
      addUserResult("gen_2", 2);
      const [head] = await capture();
      expect(head!.headExpectedSyncVersion).toBe(6);
      expect((await payloads())[0]!.doc.docId).not.toBe(payload!.doc.docId);
      await upload(7);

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

    it("takes the text of another device, which counts as edited", async () => {
      const doc = await withUploadedView();
      const { revision } = view();
      await pull(viewItem(6, addText(doc, "From the phone")));
      expect(view()).toMatchObject({
        content: "result of run 1\n\nFrom the phone\n",
        revision: revision + 1,
      });
      expect(edited()).toBe(true);
    });

    it("merges its edit with the one of another device at the upload", async () => {
      const doc = await withUploadedView();
      saveNoteViewBody(viewId, addText(doc, "From here"));
      const mine = open();
      await pull(viewItem(6, addText(doc, "From the phone")));
      expect(view().content).not.toContain("From the phone");

      await upload(7, viewItem(7, addText(mine, "From the phone")));
      expect(view().content).toContain("From here");
      expect(view().content).toContain("From the phone");
      expect(await payloads()).toEqual([]);
    });

    it("drops its edit when the server has a new text", async () => {
      const doc = await withUploadedView();
      type("my text\n");
      await pull(viewItem(6, docOf("a new result\n")));
      expect(view().content).toBe("a new result\n");
      expect(await payloads()).toEqual([]);
      saveNoteViewBody(viewId, addText(doc, "Late"));
      expect(view().content).toBe("a new result\n");
    });

    it("keeps a new text when the reply to an older edit comes later", async () => {
      const doc = await withUploadedView();
      type("my text\n");
      const heads = await capture();
      addUserResult("gen_2", 2);
      await applyPushResults(fence, heads, [
        {
          syncId: viewId,
          status: "ok",
          applied: true,
          syncVersion: 7,
          canonical: viewItem(7, addText(doc, "From the phone")),
        },
      ]);
      expect(view().content).toBe("result of run 2\n");
      expect(await uploadText()).toBe("result of run 2\n");
      expect(await capture()).toMatchObject([{ headExpectedSyncVersion: 7 }]);
    });

    it("is hidden until its note comes", async () => {
      const [note] = database.db.delete(notes).returning().all();
      await pull(viewItem(6, docOf("from another device\n")));
      expect(getNoteView(viewId)).toBeNull();
      database.db.insert(notes).values(note!).run();
      expect(view().content).toBe("from another device\n");
    });

    it("goes with its note, also with an edit, and also if one pull has both", async () => {
      const doc = await withUploadedView();
      type("my text\n");
      await pull(deletedNote(6));
      expect(allViews()).toEqual([]);
      expect(await payloads()).toEqual([]);
      await pull(deletedNote(7), viewItem(7, doc));
      expect(allViews()).toEqual([]);
    });

    it("stays deleted after a delete on another device, until the user asks again", async () => {
      const doc = await withUploadedView();
      type("my text\n");
      await pull(viewItem(6, null));
      expect(getNoteView(viewId)).toBeNull();
      expect(userChangeOf(viewId)).toBe("deleted");
      expect(await payloads()).toEqual([]);
      expect(saveNoteViewBody(viewId, addText(doc, "Late")).status).toBe(
        "deleted",
      );
      addResult("gen_2", 2, { accountId: "alice" });
      expect(apply("gen_2")).toBe("dropped");

      addUserResult("gen_3", 3);
      expect(await capture()).toMatchObject([{ headExpectedSyncVersion: 6 }]);
    });

    it("is not written by itself after a delete that came before the first result", async () => {
      await pull(viewItem(5, null));
      addResult("gen_1", 1);
      expect(apply("gen_1")).toBe("dropped");
    });

    it("an agreement to replace edits does not count for a view that was made again", async () => {
      await withUploadedView();
      type("my text\n");
      await upload(6);
      const replacesRevision = view().revision;
      await pull(viewItem(7, null));
      await pull(viewItem(8, docOf("a new one of another device\n")));
      addResult("gen_2", 2, {
        accountId: "alice",
        trigger: "user",
        replacesRevision,
      });
      for (let edit = 0; edit < 3; edit++) {
        expect(view().revision).not.toBe(replacesRevision);
        type(`edit ${edit}\n`);
      }
      expect(apply("gen_2")).toBe("dropped");
    });

    it("uploads the edits of a view that had no account when the download came", async () => {
      database.db.update(notes).set({ accountId: null }).run();
      withView();
      await pull(viewItem(5, docOf("from another device\n")));
      type("my text\n");
      expect(await payloads()).toHaveLength(1);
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
