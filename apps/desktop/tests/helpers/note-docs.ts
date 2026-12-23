import { randomUUID } from "node:crypto";
import { createNoteDoc, noteDocToMarkdown } from "@amical/note-doc";
import * as Y from "yjs";
import type { NoteBody, NoteDocState } from "@/notes/types";

export const docOf = (markdown: string): NoteDocState => ({
  docId: randomUUID(),
  state: createNoteDoc(markdown),
});

/** Replaces all text of an open document, as a user does in an editor. */
export function retypeDoc(doc: Y.Doc, markdown: string): void {
  const typed = new Y.Doc();
  Y.applyUpdate(typed, createNoteDoc(markdown));
  const blocks = typed.getXmlFragment("default").toArray();
  doc.transact(() => {
    const content = doc.getXmlFragment("default");
    content.delete(0, content.length);
    content.insert(
      0,
      blocks.map((block) => block.clone() as Y.XmlElement),
    );
  });
}

export function retype(
  { docId, state }: NoteDocState,
  markdown: string,
): NoteDocState {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  retypeDoc(doc, markdown);
  return { docId, state: Y.encodeStateAsUpdate(doc) };
}

export function paragraphOf(text: string): Y.XmlElement {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  return paragraph;
}

/** Adds a paragraph at the end of a document. */
export function addText(
  { docId, state }: NoteDocState,
  text: string,
): NoteDocState {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  doc.getXmlFragment("default").push([paragraphOf(text)]);
  return { docId, state: Y.encodeStateAsUpdate(doc) };
}

export function readyBody(body: NoteBody) {
  if (body.status !== "ready") throw new Error(`Note is ${body.status}`);
  return body;
}

export const markdownOf = (body: NoteBody): string =>
  noteDocToMarkdown(readyBody(body).state);

/** The text runs of each block, with the names of their marks. */
export function textOf(markdown: string): { text: string; marks: string[] }[] {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, createNoteDoc(markdown));
  const runs = (parent: Y.XmlFragment): { text: string; marks: string[] }[] =>
    parent.toArray().flatMap((child) => {
      if (child instanceof Y.XmlElement)
        return child.nodeName === "hardBreak"
          ? [{ text: "\n", marks: [] }]
          : runs(child);
      return (child as Y.XmlText)
        .toDelta()
        .map((run: { insert: string; attributes?: object }) => ({
          text: run.insert,
          marks: Object.keys(run.attributes ?? {}).sort(),
        }));
    });
  return runs(doc.getXmlFragment("default"));
}
