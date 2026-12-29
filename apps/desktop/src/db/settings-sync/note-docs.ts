import {
  NOTE_DOC_FORMAT,
  mergeNoteDocs,
  updateNoteDoc,
} from "@amical/note-doc";
import { eq } from "drizzle-orm";
import type { NoteDocState } from "../../notes/types";
import { noteDocs, notes, type Note, type NoteDoc } from "../schema";
import { enqueueLocalMutation } from "./mutations";
import { noteAdapter, writeNote } from "./notes";
import type { SyncCollectionAdapter, SyncDatabase } from "./types";

// Notes that sync as Yjs documents. The rules are in src/notes/README.md.

export const findNoteDoc = (
  database: SyncDatabase,
  noteId: string,
): NoteDoc | undefined =>
  database.select().from(noteDocs).where(eq(noteDocs.noteId, noteId)).get();

/** The document has blocks that this app version does not know. */
export const isReadOnlyDoc = (doc: Pick<NoteDoc, "format"> | undefined) =>
  !!doc && doc.format > NOTE_DOC_FORMAT;

function writeNoteDoc(database: SyncDatabase, doc: NoteDoc): void {
  const { noteId: _noteId, ...values } = doc;
  database
    .insert(noteDocs)
    .values(doc)
    .onConflictDoUpdate({ target: noteDocs.noteId, set: values })
    .run();
}

/** A document as sync sends it. */
export const docPayload = ({
  docId,
  format,
  state,
}: Omit<NoteDoc, "noteId">) => ({
  docId,
  format,
  state: state.toString("base64"),
});

/** Puts the document of a note in the upload queue. Null deletes the note. */
export function queueNoteDoc(
  database: SyncDatabase,
  { id, accountId, createdAt }: Note,
  doc: NoteDoc | null,
): void {
  enqueueLocalMutation(
    database,
    { scopeType: "user", scopeId: accountId! },
    "note_v2",
    id,
    doc && { doc: docPayload(doc), createdAtMs: createdAt.getTime() },
  );
}

function saveEditedDoc(database: SyncDatabase, note: Note, doc: NoteDoc): void {
  writeNoteDoc(database, doc);
  queueNoteDoc(database, note, doc);
}

/** Makes a new note of this account a document, with the text of its editor. */
export function addNoteDoc(
  database: SyncDatabase,
  note: Note,
  { docId, state }: NoteDocState,
): void {
  const { id: noteId, title, icon } = note;
  const withMeta = updateNoteDoc(state, null, { title, icon });
  saveEditedDoc(database, note, {
    noteId,
    docId,
    format: NOTE_DOC_FORMAT,
    state: Buffer.from(withMeta),
  });
}

/** Merges an edited state of the same document into a note. Returns the note. */
export function editNoteDoc(
  database: SyncDatabase,
  note: Note,
  doc: NoteDoc,
  edited: Uint8Array,
): Note {
  const { state, markdown, title, icon, isChanged } = mergeNoteDocs(
    doc.state,
    edited,
  );
  // The document can change without the text, for example after an undo.
  if (!isChanged) return note;
  const content = markdown ?? note.content;
  const isNewText =
    content !== note.content || title !== note.title || icon !== note.icon;
  const saved = database
    .update(notes)
    .set({
      title,
      icon,
      content,
      syncError: null,
      ...(isNewText && { updatedAt: new Date() }),
    })
    .where(eq(notes.id, note.id))
    .returning()
    .get()!;
  saveEditedDoc(database, saved, { ...doc, state: Buffer.from(state) });
  return saved;
}

export const noteDocAdapter: SyncCollectionAdapter<"note_v2"> = {
  docIdOf: ({ doc }) => doc.docId,

  replaces: "note",

  write(database, fence, syncId, payload) {
    writeNote(database, fence.scopeId, syncId, payload);
    if (payload) {
      const { docId, format, state } = payload.doc;
      writeNoteDoc(database, {
        noteId: syncId,
        docId,
        format,
        state: Buffer.from(state, "base64"),
      });
    }
  },

  // The server makes the document of a note from before the sign-in.
  listUnsynced: () => [],

  onReject: noteAdapter.onReject,
};
