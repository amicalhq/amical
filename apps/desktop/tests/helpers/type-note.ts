import { loadNoteBody, saveNoteBody } from "@/db/note-body";
import { docOf, retype } from "./note-docs";

/** Opens a note, replaces its text and saves it, as an editor does. */
export function typeNote(noteId: string, markdown: string) {
  const opened = loadNoteBody(noteId);
  if (opened.status !== "ready") return saveNoteBody(noteId, docOf(markdown));
  return saveNoteBody(noteId, retype(opened, markdown), opened.origin);
}
