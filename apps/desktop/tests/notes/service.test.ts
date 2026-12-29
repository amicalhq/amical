import {
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { ipcMain, BrowserWindow, type IpcMainEvent } from "electron";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { setTestDatabase } from "../setup";
import NotesService from "@/services/notes-service";
import { updateSettingsSection } from "@/db/app-settings";
import { notes, yjsUpdates, syncOutbox } from "@/db/schema";
import { loadNoteBody } from "@/db/note-body";
import {
  adoptVisibleRows,
  applyPullPages,
  applyPushResults,
  beginUserSyncSession,
  capturePushHeads,
  pauseSyncSession,
} from "@/db/sync";
import * as Y from "yjs";
import type { ElectronAPI } from "@/types/electron-api";
import type { NoteBody, NoteBodyChange } from "@/notes/types";
import { NoteDocProvider } from "@/renderer/main/providers/note-doc-provider";
import {
  docOf,
  markdownOf,
  readyBody,
  retype,
  retypeDoc,
} from "../helpers/note-docs";

let database: TestDatabase;
const service = NotesService.getInstance();
const load = vi
  .mocked(ipcMain.on)
  .mock.calls.find(([channel]) => channel === "notes:loadBody")![1];
const save = vi
  .mocked(ipcMain.on)
  .mock.calls.find(([channel]) => channel === "notes:saveBody")![1];
const oldSave = vi
  .mocked(ipcMain.handle)
  .mock.calls.find(([channel]) => channel === "notes:saveYjsUpdate")![1];
beforeEach(async () => {
  pauseSyncSession();
  database = await createTestDatabase();
  setTestDatabase(database.db);
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([]);
});
afterEach(async () => {
  pauseSyncSession();
  await database.close();
});
const ipcSave: ElectronAPI["notes"]["saveBody"] = (noteId, doc, origin) => {
  const event = {} as IpcMainEvent;
  save(event, { noteId, doc, origin });
  return event.returnValue;
};
const loadBody = (noteId: string): NoteBody => {
  const event = {} as IpcMainEvent;
  load(event, noteId);
  return event.returnValue.body;
};
/** Opens the note, replaces its text and saves it. */
const type = (noteId: string, markdown: string) =>
  ipcSave(noteId, retype(readyBody(loadBody(noteId)), markdown));

describe("normal note service and IPC", () => {
  it("keeps CRUD, title/icon updates and search attached to the same Markdown body", async () => {
    const note = await service.createNote({ title: "Searchable", icon: "🌻" });
    expect(note.contentFormat).toBe("markdown-v1");
    expect(type(note.id, "# body\n")).toEqual({ status: "saved" });
    await service.updateNote(note.id, { title: "Renamed", icon: "📝" });
    expect(await service.getNote(note.id)).toMatchObject({
      id: note.id,
      title: "Renamed",
      icon: "📝",
      content: "# body\n",
    });
    expect(await service.listNotes({ search: "Renamed" })).toHaveLength(1);
    const opened = loadBody(note.id);
    expect(markdownOf(opened)).toBe("# body\n");
    await service.deleteNote(note.id);
    const late = retype(readyBody(opened), "delayed");
    expect(ipcSave(note.id, late)).toMatchObject({ status: "deleted" });
    expect(await service.getNote(note.id)).toBeNull();
  });
  it("rejects malformed IPC without writing or throwing across sendSync", async () => {
    const note = await service.createNote({ title: "safe" });
    const doc = docOf("bad\n");
    const opened = readyBody(loadBody(note.id));
    for (const input of [
      { noteId: note.id, doc: {} },
      { noteId: note.id, doc: { ...doc, docId: "42" } },
      { noteId: note.id, doc: { ...opened, state: new Uint8Array([255]) } },
      { noteId: -1, doc },
      { noteId: "42", doc },
      { noteId: "not-a-uuid", doc },
      { noteId: NaN, doc },
    ]) {
      const event = { returnValue: undefined };
      save(event as IpcMainEvent, input);
      expect(event.returnValue).toMatchObject({ status: "error" });
    }
    expect(markdownOf(loadBody(note.id))).toBe("");
  });
  it("freezes legacy Yjs updates and rejects old renderer writes", async () => {
    const note = database.db
      .insert(notes)
      .values({ title: "legacy" })
      .returning()
      .get();
    const doc = new Y.Doc();
    doc
      .getText("content")
      .insert(0, JSON.stringify({ root: { type: "root", children: [] } }));
    database.db
      .insert(yjsUpdates)
      .values({
        noteId: note.id,
        updateData: Buffer.from(Y.encodeStateAsUpdate(doc)),
      })
      .run();
    doc.destroy();
    const backup = database.db.select().from(yjsUpdates).all();
    expect(() => oldSave({} as never, note.id, new ArrayBuffer(0))).toThrow(
      "Reload",
    );
    loadNoteBody(note.id);
    service.cleanup();
    expect(database.db.select().from(yjsUpdates).all()).toEqual(backup);
    await service.deleteNote(note.id);
    expect(database.db.select().from(yjsUpdates).all()).toEqual([]);
  });
});

describe("empty notes", () => {
  const saved = () => database.db.select().from(notes).all();

  it("does not save a new note that the user leaves empty", async () => {
    await beginUserSyncSession("alice");
    const note = await service.createNote({});
    expect(await service.getNote(note.id)).toMatchObject({ title: "" });
    // Typed a space, or typed and erased, before anything was saved.
    expect(type(note.id, "&#x20;\n")).toMatchObject({ status: "saved" });
    expect(markdownOf(loadBody(note.id))).toBe("&#x20;\n");
    expect(type(note.id, "")).toMatchObject({ status: "saved" });

    expect(saved()).toEqual([]);
    expect(await service.listNotes()).toEqual([]);
    expect(database.db.select().from(syncOutbox).all()).toEqual([]);
  });

  it.each([
    ["text", (id: string) => type(id, "Hello\n"), { content: "Hello\n" }],
    [
      "title",
      (id: string) => service.updateNote(id, { title: "Plan" }),
      { title: "Plan" },
    ],
    [
      "icon",
      (id: string) => service.updateNote(id, { icon: "🌻" }),
      { icon: "🌻" },
    ],
  ])("saves a new note with its first %s", async (_name, edit, expected) => {
    await beginUserSyncSession("alice");
    const { id } = await service.createNote({});
    await edit(id);
    expect(saved()).toMatchObject([{ id, accountId: "alice", ...expected }]);
    expect(database.db.select().from(syncOutbox).all()).toHaveLength(1);
  });

  it("finds a note by the title that the list shows", async () => {
    const { id } = await service.createNote({});
    type(id, "Q\\&A for Sun**day**\n\nOther text\n");
    const titled = await service.createNote({ title: "Work" });
    type(titled.id, "Q\\&A for Sunday\n");
    expect(await service.listNotes({ search: "q&a for sunday" })).toMatchObject(
      [{ id }],
    );
    expect(await service.listNotes({ search: "other" })).toEqual([]);
  });
});

describe("open local editors during automatic adoption", () => {
  let provider: NoteDocProvider | undefined;
  let refresh: (change: NoteBodyChange) => void;

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    provider?.destroy();
    provider = undefined;
    vi.useRealTimers();
  });

  async function openLocalNote() {
    const note = await service.createNote({ title: "Local draft" });
    type(note.id, "Saved before login\n");
    provider = new NoteDocProvider(readyBody(loadNoteBody(note.id)), {
      loadBody: loadNoteBody,
      saveBody: ipcSave,
      onBodyChange: (handler) => {
        refresh = handler;
        return () => {};
      },
    });
    retypeDoc(provider.doc, "Typing during login\n");
    await adoptVisibleRows(await beginUserSyncSession("alice"));
    return note;
  }

  it.each([true, false])(
    "preserves the visible pending draft when credentials expire (adoption notification: %s)",
    async (notifyAdoption) => {
      const note = await openLocalNote();
      if (notifyAdoption) refresh({});
      pauseSyncSession();
      await updateSettingsSection("auth", {
        isAuthenticated: false,
        idToken: null,
        accessToken: null,
        refreshToken: null,
        expiresAt: null,
        userInfo: { sub: "alice" },
      });
      // This may be the first refresh the editor receives after login.
      refresh({});
      vi.runAllTimers();

      expect(await service.getNote(note.id)).toMatchObject({
        accountId: "alice",
        content: "Typing during login\n",
      });
      expect(database.db.select().from(notes).all()).toMatchObject([
        { id: note.id, accountId: "alice", content: "Typing during login\n" },
      ]);
      expect(database.db.select().from(syncOutbox).all()).toMatchObject([
        {
          scopeId: "alice",
          syncId: note.id,
          desiredPayload: { body: { content: "Typing during login\n" } },
        },
      ]);
    },
  );

  it.each([true, false])(
    "recovers the draft after a remote deletion (adoption notification: %s)",
    async (notifyAdoption) => {
      const note = await openLocalNote();
      if (notifyAdoption) refresh({});
      const fence = {
        accountId: "alice",
        scopeType: "user" as const,
        scopeId: "alice",
      };
      // Sync can finish before a busy editor handles its notifications or timer.
      const { heads } = await capturePushHeads(fence);
      await applyPushResults(fence, heads, [
        { status: "ok", syncId: note.id, syncVersion: 1, applied: true },
      ]);
      await applyPullPages(fence, [
        {
          collection: "note",
          cursor: 2,
          items: [
            {
              collection: "note",
              syncId: note.id,
              syncVersion: 2,
              payload: null,
            },
          ],
        },
      ]);
      pauseSyncSession();
      await updateSettingsSection("auth", {
        isAuthenticated: false,
        idToken: null,
        accessToken: null,
        refreshToken: null,
        expiresAt: null,
        userInfo: { sub: "alice" },
      });
      refresh({});

      const recovered = database.db.select().from(notes).all();
      expect(recovered).toMatchObject([
        { accountId: "alice", content: "Typing during login\n" },
      ]);
      expect(recovered[0].id).not.toBe(note.id);
      expect(await service.getNote(recovered[0].id)).toMatchObject({
        accountId: "alice",
        content: "Typing during login\n",
      });
      expect(database.db.select().from(syncOutbox).all()).toMatchObject([
        {
          scopeId: "alice",
          syncId: recovered[0].id,
          desiredPayload: { body: { content: "Typing during login\n" } },
        },
      ]);
    },
  );

  it("does not recreate an adopted note deleted before the pending save", async () => {
    const note = await openLocalNote();
    await service.deleteNote(note.id);
    refresh({});
    expect(database.db.select().from(notes).all()).toEqual([]);
    expect(database.db.select().from(syncOutbox).all()).toMatchObject([
      { scopeId: "alice", syncId: note.id, desiredPayload: null },
    ]);
  });
});
