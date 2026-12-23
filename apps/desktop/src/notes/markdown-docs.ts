import { randomUUID } from "node:crypto";
import { createNoteDoc, mergeNoteDocs } from "@amical/note-doc";
import type { NoteDocState } from "./types";

interface MarkdownDoc extends NoteDocState {
  /** The Markdown of the note that has the same text as the document. */
  content: string;
}

/**
 * The editor always works on a document. A note that is stored as Markdown gets
 * one in memory. All windows must share it: two documents from the same Markdown
 * would merge to a text that is there two times.
 */
const docs = new Map<string, MarkdownDoc>();

export function markdownDocOf(noteId: string, content: string): MarkdownDoc {
  const known = docs.get(noteId);
  // With another text, a download changed the note. So the document is old.
  if (known?.content === content) return known;
  const doc = {
    docId: randomUUID(),
    state: createNoteDoc(content),
    content,
  };
  docs.set(noteId, doc);
  return doc;
}

/**
 * Merges the document of an editor and keeps the result. `isStale` means that the
 * editor still had the document from before a download.
 */
export function mergeMarkdownDoc(
  noteId: string,
  content: string,
  edited: NoteDocState,
): { content: string; isStale: boolean } {
  const known = markdownDocOf(noteId, content);
  const isStale = known.docId !== edited.docId;
  const { state, markdown } = mergeNoteDocs(
    isStale ? null : known.state,
    edited.state,
  );
  const merged = { docId: edited.docId, state, content: markdown ?? content };
  docs.set(noteId, merged);
  return { content: merged.content, isStale };
}

/** Whether an editor has the document that this app made from this Markdown. */
export function isMarkdownDoc(
  noteId: string,
  content: string | null,
  docId: string,
): boolean {
  const known = docs.get(noteId);
  return known?.docId === docId && known.content === content;
}

export function dropMarkdownDoc(noteId: string): void {
  docs.delete(noteId);
}
