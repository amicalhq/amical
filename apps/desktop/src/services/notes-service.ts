import { EventEmitter } from "node:events";
import { SyncIdSchema } from "@amical/api-contracts/apps/v1";
import { createEntityId } from "@amical/types";
import { BrowserWindow, ipcMain } from "electron";
import { z } from "zod";
import {
  createNote,
  getNotes,
  getNoteById,
  updateNote,
  deleteNote,
} from "../db/notes";
import { loadNoteBody, saveNoteBody } from "../db/note-body";
import type { Note } from "../db/schema";
import {
  dropMarkdownDoc,
  markdownDocOf,
  mergeMarkdownDoc,
} from "../notes/markdown-docs";
import { isEmptyNote } from "../notes/title";
import type {
  NoteBody,
  NoteBodyChange,
  NoteDocState,
  NoteSaveResult,
} from "../notes/types";
import { logger } from "../main/logger";

const saveSchema = z.object({
  noteId: SyncIdSchema,
  doc: z.object({ docId: z.uuid(), state: z.instanceof(Uint8Array) }),
  origin: z
    .object({
      accountId: z.string().min(1).nullable(),
      title: z.string(),
      icon: z.string().nullable(),
      createdAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    })
    .optional(),
});

export interface NoteCreateOptions {
  title?: string;
  icon?: string | null;
}

export interface NoteUpdateOptions {
  expectedRemoteVersion?: number | null;
  originalTitle?: string;
  originalIcon?: string | null;
  title?: string;
  transcriptionId?: number | null;
  icon?: string | null;
}

type NoteDraft = NonNullable<Awaited<ReturnType<typeof getNoteById>>>;

/** A user deleted a note on this device; the rows of its recordings are gone. */
export interface NoteDeleted {
  noteId: string;
  recordingIds: string[];
}

interface NotesServiceEvents {
  "note-deleted": [NoteDeleted];
}

class NotesService extends EventEmitter<NotesServiceEvents> {
  private static instance: NotesService;
  // New notes with nothing in them. A note is saved with its first text, title,
  // icon or recording, so one that the user leaves empty is never in the
  // database.
  private drafts = new Map<string, NoteDraft>();

  private constructor() {
    super();
    this.setupIPCHandlers();
  }

  private setupIPCHandlers(): void {
    ipcMain.on("notes:loadBody", (event, noteId: unknown) => {
      try {
        event.returnValue = { body: this.loadBody(SyncIdSchema.parse(noteId)) };
      } catch (error) {
        logger.main.error("Failed to load note body", error);
        event.returnValue = { error: "Failed to load note" };
      }
    });
    ipcMain.on("notes:saveBody", (event, input: unknown) => {
      try {
        const { noteId, doc, origin } = saveSchema.parse(input);
        const result =
          this.saveDraftBody(noteId, doc) ?? saveNoteBody(noteId, doc, origin);
        event.returnValue = result;
        if (result.status === "saved") {
          this.notifyBodyChange({ noteId });
        }
      } catch (error) {
        logger.main.error("Failed to save note body", error);
        event.returnValue = { status: "error", message: "Failed to save note" };
      }
    });
    // An old renderer must not append to the frozen recovery data.
    ipcMain.handle("notes:saveYjsUpdate", () => {
      throw new Error("Reload this window to edit notes");
    });
  }

  private loadBody(noteId: string): NoteBody {
    const draft = this.drafts.get(noteId);
    if (!draft) return loadNoteBody(noteId);
    const { docId, state } = markdownDocOf(noteId, draft.content ?? "");
    return { status: "ready", noteId, docId, state };
  }

  private saveDraftBody(
    noteId: string,
    edited: NoteDocState,
  ): NoteSaveResult | null {
    const draft = this.drafts.get(noteId);
    if (!draft) return null;
    // The first text saves the note, with the merged document.
    const { content } = mergeMarkdownDoc(noteId, draft.content ?? "", edited);
    this.changeDraft(noteId, { content });
    return { status: "saved" };
  }

  /** Changes a draft, and saves it if it is not empty now. Null if no draft. */
  private changeDraft(
    id: string,
    changes: Partial<Pick<Note, "title" | "icon" | "content">>,
  ): NoteDraft | null {
    const draft = this.drafts.get(id);
    if (!draft) return null;
    const changed = { ...draft, ...changes };
    if (isEmptyNote(changed)) {
      this.drafts.set(id, changed);
      return changed;
    }
    const note = createNote(changed);
    this.drafts.delete(id);
    return { ...note, remoteVersion: null, isReadOnly: false };
  }

  /** Saves a draft also while it is empty: a recording needs the note. */
  saveDraft(id: string): void {
    const draft = this.drafts.get(id);
    if (!draft) return;
    createNote(draft);
    this.drafts.delete(id);
    this.notifyBodyChange({ noteId: id });
  }

  private notifyBodyChange(change: NoteBodyChange) {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send("notes:bodyChanged", change);
    }
  }

  public static getInstance(): NotesService {
    if (!NotesService.instance) {
      NotesService.instance = new NotesService();
    }
    return NotesService.instance;
  }

  async createNote(options: NoteCreateOptions) {
    const now = new Date();
    const draft: NoteDraft = {
      id: createEntityId("note"),
      accountId: null,
      syncError: null,
      title: options.title ?? "",
      content: "",
      contentFormat: "markdown-v1",
      legacyContent: null,
      migrationError: null,
      icon: options.icon ?? null,
      createdAt: now,
      updatedAt: now,
      remoteVersion: null,
      isReadOnly: false,
    };
    this.drafts.set(draft.id, draft);
    const note = this.changeDraft(draft.id, {})!;

    this.notifyBodyChange({ noteId: note.id });
    return note;
  }

  async getNote(id: string) {
    return this.drafts.get(id) ?? (await getNoteById(id));
  }

  async listNotes(options?: {
    limit?: number;
    offset?: number;
    sortBy?: "title" | "updatedAt" | "createdAt";
    sortOrder?: "asc" | "desc";
    search?: string;
    transcriptionId?: number | null;
  }) {
    return await getNotes(options);
  }

  async updateNote(id: string, options: NoteUpdateOptions) {
    const { expectedRemoteVersion, originalTitle, originalIcon, ...updates } =
      options;
    const note =
      this.changeDraft(id, updates) ??
      (await updateNote(id, updates, expectedRemoteVersion, {
        title: originalTitle,
        icon: originalIcon,
      }));
    if (note) this.notifyBodyChange({ noteId: id });
    return note;
  }

  async deleteNote(id: string) {
    const draft = this.drafts.get(id);
    this.drafts.delete(id);
    dropMarkdownDoc(id);
    const deleted = draft
      ? { note: draft, recordingIds: [] }
      : await deleteNote(id);
    if (!deleted) return null;
    this.notifyBodyChange({ noteId: id, deleted: true });
    this.emit("note-deleted", {
      noteId: id,
      recordingIds: deleted.recordingIds,
    });
    return deleted.note;
  }

  // No Yjs writes or compaction: legacy rows are retained migration backups.
  cleanup() {}
}

export default NotesService;
