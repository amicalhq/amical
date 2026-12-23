import { Node } from '@tiptap/pm/model';
import { prosemirrorToYXmlFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { noteSchema } from './blocks.js';
import { markdownToNote, noteToMarkdown, type NoteNode } from './markdown.js';

/** The field that TipTap's Collaboration extension uses by default. */
const FIELD = 'default';

const contentOf = (doc: Y.Doc) => doc.getXmlFragment(FIELD);

function load(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

/**
 * The content. It throws for a block or mark that this version does not know, and for a block in a
 * wrong place. The other reader of y-tiptap deletes such blocks from the document.
 */
function read(doc: Y.Doc): Node {
  if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error('Incomplete note document');
  // Text under another name would look like an empty note. Other helpers of y-tiptap have one.
  const names = [...doc.share.keys()];
  if (names.some(name => name !== FIELD)) throw new Error('Unknown field in the note document');
  const note = Node.fromJSON(noteSchema, yXmlFragmentToProsemirrorJSON(contentOf(doc)));
  note.check();
  return note;
}

const LIST_ITEMS: Record<string, string> = {
  bulletList: 'listItem',
  orderedList: 'listItem',
  taskList: 'taskItem',
};

/**
 * Two correct edits can merge into a list with no items, or into an item that does not start with a
 * paragraph. An editor deletes such a block with all that is in it, so this makes it correct again.
 * It only adds: a device can have new text in a block that is empty here.
 */
function repair(parent: Y.XmlFragment): void {
  const name = parent instanceof Y.XmlElement ? parent.nodeName : 'doc';
  const first = parent.length ? parent.get(0) : null;
  const startsWithParagraph = first instanceof Y.XmlElement && first.nodeName === 'paragraph';
  const isItem = name === 'listItem' || name === 'taskItem';
  if (isItem ? !startsWithParagraph : !first && (name === 'doc' || name === 'blockquote')) {
    parent.insert(0, [new Y.XmlElement('paragraph')]);
  } else if (!first && LIST_ITEMS[name]) {
    parent.insert(0, [new Y.XmlElement(LIST_ITEMS[name])]);
  }
  for (const child of parent.toArray()) if (child instanceof Y.XmlElement) repair(child);
}

/**
 * A new document from Markdown. Never merge two documents from two calls, also not for the same
 * Markdown: the text would be there two times.
 */
export function createNoteDoc(markdown: string): Uint8Array {
  const doc = new Y.Doc();
  const note = markdownToNote(markdown);
  // An editor shows a paragraph for an empty note. With one in the document it has nothing to add.
  if (!note.content?.length) note.content = [{ type: 'paragraph' }];
  prosemirrorToYXmlFragment(Node.fromJSON(noteSchema, note), contentOf(doc));
  return Y.encodeStateAsUpdate(doc);
}

const toMarkdown = (note: Node) => noteToMarkdown(note.toJSON() as NoteNode);

/** Throws when the document cannot be read. */
export function noteDocToMarkdown(state: Uint8Array): string {
  return toMarkdown(read(load(state)));
}

/**
 * Merges `incoming` into `stored`. Both are full states of the same document; `stored` is null for
 * a new document. `markdown` is null when the content did not change. Throws when the result cannot
 * be read.
 */
export function mergeNoteDocs(
  stored: Uint8Array | null,
  incoming: Uint8Array
): { state: Uint8Array; markdown: string | null } {
  const doc = stored ? load(stored) : new Y.Doc();
  const before = stored ? read(doc) : null;
  Y.applyUpdate(doc, incoming);
  let note: Node;
  try {
    note = read(doc);
  } catch {
    doc.transact(() => repair(contentOf(doc)));
    note = read(doc);
  }
  const changed = !before || !note.eq(before);
  return { state: Y.encodeStateAsUpdate(doc), markdown: changed ? toMarkdown(note) : null };
}
