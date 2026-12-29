import { NOTE_DOC_FORMAT, mergeNoteDocs } from "@amical/note-doc";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  createNote,
  deleteNote,
  getNoteById,
  getNotes,
  setNoteTitleIfEmpty,
  updateNote,
} from "@/db/notes";
import { loadNoteBody, saveNoteBody } from "@/db/note-body";
import { syncItemState, syncOutbox } from "@/db/schema";
import { findNoteDoc } from "@/db/settings-sync/note-docs";
import { pauseSyncSession } from "@/db/sync";
import { hasPendingUserData } from "@/db/user-data";
import { DocServer, syncNotes } from "../helpers/doc-server";
import { addText, docOf, markdownOf, readyBody } from "../helpers/note-docs";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { typeNote } from "../helpers/type-note";
import { setTestDatabase } from "../setup";

let database: TestDatabase;
let server: DocServer;
beforeEach(async () => {
  vi.stubEnv("CORE_API_URL", "https://core.test");
  pauseSyncSession();
  database = await createTestDatabase();
  setTestDatabase(database.db);
  server = new DocServer("alice");
});
afterEach(async () => {
  pauseSyncSession();
  await database.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const open = (noteId: string) => readyBody(loadNoteBody(noteId));
const write = (noteId: string, text: string) =>
  saveNoteBody(noteId, addText(open(noteId), text));
const docRow = (noteId: string) => findNoteDoc(database.db, noteId);
const queued = () => database.db.select().from(syncOutbox).all();
/** Does something once, when the server has a push but the app has no reply. */
const duringPush = (action: () => unknown) => {
  server.beforeReply = async () => {
    server.beforeReply = () => {};
    await action();
  };
};

/** A note that this device and the server have as the same document. */
async function syncedNote(content = "First\n") {
  await syncNotes(server);
  const note = await createNote({ title: "Plan", icon: "🌻", content });
  await syncNotes(server);
  return note;
}

describe("notes as documents", () => {
  it("uploads a new note as the document that its editor has", async () => {
    await syncNotes(server);
    const note = await createNote({ title: "Plan", icon: "🌻" });
    const { docId, state } = open(note.id);
    expect(mergeNoteDocs(null, state)).toMatchObject({
      title: "Plan",
      icon: "🌻",
    });
    typeNote(note.id, "# Text\n");
    await syncNotes(server);

    expect(server.docOf(note.id).docId).toBe(docId);
    expect(server.notes.get(note.id)?.payload).toMatchObject({
      title: "Plan",
      icon: "🌻",
      body: { content: "# Text\n" },
      createdAtMs: note.createdAt.getTime(),
    });
    expect(server.pushes).toEqual({ note: 0, note_v2: 1 });
    expect(hasPendingUserData()).toBe(false);

    // The app has its own edit already.
    const notify = vi.fn();
    await syncNotes(server, notify);
    expect(notify).not.toHaveBeenCalled();
  });

  it("changes a Markdown note over, also when an editor has unsaved text", async () => {
    const note = await createNote({ title: "Old", content: "Old text\n" });
    const editor = open(note.id);
    await syncNotes(server);
    expect(server.pushes).toEqual({ note: 1, note_v2: 0 });
    await syncNotes(server);

    expect(docRow(note.id)?.docId).toBe(server.docOf(note.id).docId);
    expect(open(note.id).docId).not.toBe(editor.docId);
    saveNoteBody(note.id, addText(editor, "Last words"));
    expect(markdownOf(open(note.id))).toBe("Old text\n\nLast words\n");
    await syncNotes(server);
    expect(server.textOf(note.id)).toBe("Old text\n\nLast words\n");
    expect(server.pushes).toEqual({ note: 1, note_v2: 1 });
    expect(database.db.select().from(syncItemState).all()).toMatchObject([
      { collection: "note_v2", acceptedPayload: null },
    ]);
  });

  it("keeps the text of another device when a Markdown note changes over", async () => {
    const note = await createNote({ title: "Old", content: "Old text\n" });
    const editor = open(note.id);
    await syncNotes(server);
    server.addText(note.id, "From the phone");
    await syncNotes(server);

    saveNoteBody(note.id, addText(editor, "Last words"));
    expect(markdownOf(open(note.id))).toBe("Old text\n\nFrom the phone\n");
  });

  it("uploads a waiting Markdown edit before the note changes over", async () => {
    server.hasDocs = false;
    const note = await syncedNote();
    server.hasDocs = true;
    write(note.id, "Not sent");
    expect(queued()).toMatchObject([{ collection: "note" }]);
    // The next edit comes before the download, so the note stays Markdown.
    duringPush(() => write(note.id, "More"));
    await syncNotes(server);
    expect(server.pushes.note).toBe(3);
    expect(docRow(note.id)).toBeUndefined();

    await syncNotes(server);
    expect(docRow(note.id)).toBeDefined();
    expect(markdownOf(open(note.id))).toBe("First\n\nNot sent\n\nMore\n");
    expect(await getNotes()).toHaveLength(1);
  });

  it("merges the text, title and icon of two devices", async () => {
    const note = await syncedNote();
    server.addText(note.id, "From the phone");
    server.setMeta(note.id, { icon: "📱" });
    write(note.id, "From the desktop");
    await updateNote(note.id, { title: "Desktop" });
    await syncNotes(server);

    const text = server.textOf(note.id)!;
    expect(text).toContain("From the phone");
    expect(text).toContain("From the desktop");
    expect(markdownOf(open(note.id))).toBe(text);
    expect(await getNotes()).toMatchObject([
      { title: "Desktop", icon: "📱", content: text },
    ]);
    expect(server.notes.get(note.id)?.payload).toMatchObject({
      title: "Desktop",
      icon: "📱",
    });
  });

  it("keeps an edit from during an upload, and downloads the rest with the next one", async () => {
    const note = await syncedNote();
    server.addText(note.id, "From the phone");
    write(note.id, "Second");
    duringPush(() => write(note.id, "Third"));
    await syncNotes(server);
    expect(markdownOf(open(note.id))).toContain("Third");
    expect(markdownOf(open(note.id))).toContain("From the phone");
    expect(server.textOf(note.id)).toBe(markdownOf(open(note.id)));
    expect(queued()).toEqual([]);
  });

  it("gives a note a title only while it has none", async () => {
    const note = await syncedNote();
    await updateNote(note.id, { title: "" });
    expect(setNoteTitleIfEmpty(note.id, "Weekly")).toBe(true);
    expect(setNoteTitleIfEmpty(note.id, "Other")).toBe(false);
    await syncNotes(server);
    expect((await getNoteById(note.id))?.title).toBe("Weekly");
    expect(server.notes.get(note.id)?.payload?.title).toBe("Weekly");
  });

  it("deletes a note for good on both sides", async () => {
    const [here, there, during] = [
      await syncedNote("Here\n"),
      await syncedNote("There\n"),
      await syncedNote("During\n"),
    ];
    // The other side has an edit that this side never saw.
    server.addText(here.id, "From the phone");
    await deleteNote(here.id);
    write(there.id, "Not sent");
    server.delete(there.id);
    write(during.id, "Last words");
    duringPush(() => deleteNote(during.id));
    await syncNotes(server);

    expect(await getNotes()).toEqual([]);
    expect(queued()).toEqual([]);
    for (const { id } of [here, there, during])
      expect(server.notes.get(id)?.payload).toBeNull();
    expect(saveNoteBody(there.id, docOf("Late\n"))).toEqual({
      status: "deleted",
    });
  });

  it("takes another document of the server without a merge", async () => {
    const note = await syncedNote();
    const editor = open(note.id);
    write(note.id, "Not sent");
    server.notes.get(note.id)!.doc = {
      ...docOf("Other\n"),
      format: NOTE_DOC_FORMAT,
    };
    server.addText(note.id, "document");
    await syncNotes(server);
    expect(markdownOf(open(note.id))).toBe("Other\n\ndocument\n");

    // An editor that still has the old document cannot bring it back.
    expect(saveNoteBody(note.id, addText(editor, "Late"))).toEqual({
      status: "saved",
    });
    expect(markdownOf(open(note.id))).toBe("Other\n\ndocument\n");
    expect(queued()).toEqual([]);
  });

  it("does not use Markdown again for a document if the server stops documents", async () => {
    const note = await syncedNote();
    const deleted = await syncedNote("Deleted\n");
    write(note.id, "Not sent");
    await deleteNote(deleted.id);
    server.hasDocs = false;
    server.pushText(note.id, "First\n\nFrom an old app\n");
    server.pushText(deleted.id, "From an old app\n");
    await syncNotes(server);
    expect(await getNotes()).toMatchObject([
      { id: note.id, content: "First\n\nNot sent\n" },
    ]);
    expect(queued()).toHaveLength(2);

    server.hasDocs = true;
    await syncNotes(server);
    expect(queued()).toEqual([]);
    expect(server.notes.get(deleted.id)?.payload).toBeNull();
    const text = server.textOf(note.id)!;
    expect(text).toContain("From an old app");
    expect(text).toContain("Not sent");
    expect(markdownOf(open(note.id))).toBe(text);
  });

  it("keeps a document that is too large, and sends it after the next edit", async () => {
    const note = await syncedNote();
    server.maxPayloadBytes = 100;
    write(note.id, "Too large");
    await syncNotes(server);
    expect(server.textOf(note.id)).toBe("First\n");
    expect((await getNoteById(note.id))?.syncError).toContain("size limit");

    server.maxPayloadBytes = 600 * 1024;
    write(note.id, "More");
    expect((await getNoteById(note.id))?.syncError).toBeNull();
    await syncNotes(server);
    expect(server.textOf(note.id)).toBe("First\n\nToo large\n\nMore\n");
  });

  it("makes a note read-only if a newer app added other blocks", async () => {
    const note = await syncedNote();
    server.docOf(note.id).format = NOTE_DOC_FORMAT + 1;
    server.addText(note.id, "From the phone");
    await syncNotes(server);

    expect(open(note.id).isReadOnly).toBe(true);
    expect(markdownOf(open(note.id))).toBe("First\n\nFrom the phone\n");
    expect(await getNoteById(note.id)).toMatchObject({ isReadOnly: true });
    write(note.id, "Refused");
    await expect(updateNote(note.id, { title: "Refused" })).rejects.toThrow();
    expect(queued()).toEqual([]);

    await deleteNote(note.id);
    await syncNotes(server);
    expect(server.notes.get(note.id)?.payload).toBeNull();
  });
});
