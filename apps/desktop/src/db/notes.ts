import { eq, desc, asc, and } from "drizzle-orm";
import { db } from "./index";
import { notes, type Note, type NewNote } from "./schema";

import { updateNoteDoc } from "@amical/note-doc";
import { dropMarkdownDoc, markdownDocOf } from "../notes/markdown-docs";
import { noteDisplayTitle } from "../notes/title";
import { removeRecordingsOfNote } from "./note-recordings";
import { isActiveCollection } from "./settings-sync/active-state";
import {
  addNoteDoc,
  editNoteDoc,
  findNoteDoc,
  isReadOnlyDoc,
  queueNoteDoc,
} from "./settings-sync/note-docs";
import {
  deleteNoteViews,
  recordNoteMutation,
  findNoteSyncState,
  noteSyncPayload,
  preserveNoteConflict,
} from "./settings-sync/notes";
import { noteOwnerAccountId, visibleNotesWhere } from "./user-data-account";

// Create a new note
export function createNote(
  data: Pick<NewNote, "id" | "title" | "icon" | "content">,
) {
  const now = new Date();

  const newNote: NewNote = {
    ...data,
    accountId: noteOwnerAccountId(),
    contentFormat: "markdown-v1",
    createdAt: now,
    updatedAt: now,
  };

  return db.transaction((tx) => {
    const note = tx.insert(notes).values(newNote).returning().get();
    if (note.accountId && isActiveCollection("note_v2")) {
      // An open editor has the same document.
      addNoteDoc(tx, note, markdownDocOf(note.id, note.content ?? ""));
      dropMarkdownDoc(note.id);
    } else recordNoteMutation(tx, note);
    return note;
  });
}

// Get all notes with optional filtering and sorting
export async function getNotes(
  options: {
    limit?: number;
    offset?: number;
    sortBy?: "title" | "updatedAt" | "createdAt";
    sortOrder?: "asc" | "desc";
    search?: string;
  } = {},
) {
  const {
    limit = 50,
    offset = 0,
    sortBy = "updatedAt",
    sortOrder = "desc",
    search,
  } = options;

  const orderFn = sortOrder === "asc" ? asc : desc;
  const query = db
    .select()
    .from(notes)
    .where(visibleNotesWhere())
    .orderBy(orderFn(notes[sortBy]));

  if (search) {
    // The title that the app shows can come from the text, so SQL cannot match it.
    const text = search.toLowerCase();
    return (await query)
      .filter((note) => noteDisplayTitle(note).toLowerCase().includes(text))
      .slice(offset, offset + limit);
  }

  return await query.limit(limit).offset(offset);
}

// Get note by ID
export async function getNoteById(id: string) {
  const result = db
    .select()
    .from(notes)
    .where(and(eq(notes.id, id), visibleNotesWhere()))
    .get();
  return result
    ? {
        ...result,
        remoteVersion: findNoteSyncState(db, result)?.remoteVersion ?? null,
        isReadOnly: isReadOnlyDoc(findNoteDoc(db, id)),
      }
    : null;
}

/** Writes a title only while the note has none; true when written. */
export function setNoteTitleIfEmpty(id: string, title: string): boolean {
  return db.transaction((tx) => {
    const note = tx
      .select()
      .from(notes)
      .where(and(eq(notes.id, id), eq(notes.title, ""), visibleNotesWhere()))
      .get();
    const doc = findNoteDoc(tx, id);
    if (!note || isReadOnlyDoc(doc)) return false;
    if (doc) {
      editNoteDoc(tx, note, doc, updateNoteDoc(doc.state, null, { title }));
      return true;
    }
    const named = tx
      .update(notes)
      .set({ title, updatedAt: new Date() })
      .where(eq(notes.id, id))
      .returning()
      .get()!;
    recordNoteMutation(tx, named);
    return true;
  });
}

// Update note
export async function updateNote(
  id: string,
  data: Partial<Pick<Note, "title" | "icon">>,
  expectedRemoteVersion?: number | null,
  original: Partial<Pick<Note, "title" | "icon">> = {},
) {
  const updateData = {
    ...data,
    updatedAt: new Date(),
  };

  return db.transaction((tx) => {
    const existing = tx
      .select()
      .from(notes)
      .where(and(eq(notes.id, id), visibleNotesWhere()))
      .get();
    if (!existing) return null;
    const doc = findNoteDoc(tx, id);
    if (doc) {
      if (isReadOnlyDoc(doc)) throw new Error("This app cannot edit the note");
      const { title, icon } = data;
      const edited = updateNoteDoc(doc.state, null, { title, icon });
      const note = editNoteDoc(tx, existing, doc, edited);
      return { ...note, remoteVersion: null };
    }
    const remoteVersion =
      findNoteSyncState(tx, existing)?.remoteVersion ?? null;
    // Only a remote change to an edited field can conflict with an editor draft.
    if (
      existing.accountId &&
      expectedRemoteVersion !== undefined &&
      expectedRemoteVersion !== remoteVersion &&
      ((data.title !== undefined &&
        data.title !== existing.title &&
        original.title !== existing.title) ||
        (data.icon !== undefined &&
          data.icon !== existing.icon &&
          original.icon !== existing.icon))
    ) {
      preserveNoteConflict(
        tx,
        {
          accountId: existing.accountId,
          scopeId: existing.accountId,
          scopeType: "user",
        },
        noteSyncPayload(existing),
      );
    }
    const note = tx
      .update(notes)
      .set(updateData)
      .where(and(eq(notes.id, id), visibleNotesWhere()))
      .returning()
      .get();
    if (note) recordNoteMutation(tx, note);
    return note ? { ...note, remoteVersion } : null;
  });
}

// Delete note, with its views and recordings
export async function deleteNote(id: string) {
  // Delete the note (yjs updates and metadata will be cascade deleted)
  return db.transaction((tx) => {
    const hasDoc = !!findNoteDoc(tx, id);
    const note = tx
      .delete(notes)
      .where(and(eq(notes.id, id), visibleNotesWhere()))
      .returning()
      .get();
    if (!note) return null;
    if (hasDoc) queueNoteDoc(tx, note, null);
    else recordNoteMutation(tx, note, true);
    deleteNoteViews(tx, note);
    removeRecordingsOfNote(tx, note.id);
    return note;
  });
}
