import type { Note } from "../db/schema";
import { firstLineOfText, isBlankMarkdown } from "./markdown";

const MAX_LENGTH = 80;

/** The start of the first line of text. Empty if the note has no text. */
export function autoNoteTitle(content: string | null | undefined): string {
  const line = [...firstLineOfText(content ?? "")];
  return line.length > MAX_LENGTH
    ? `${line.slice(0, MAX_LENGTH).join("").trimEnd()}…`
    : line.join("");
}

/** The title that the user gave the note, or else its automatic title. */
export function noteDisplayTitle(note: Pick<Note, "title" | "content">) {
  return note.title.trim() || autoNoteTitle(note.content);
}

export function isEmptyNote(note: Pick<Note, "title" | "icon" | "content">) {
  return (
    !note.title.trim() && !note.icon && isBlankMarkdown(note.content ?? "")
  );
}
