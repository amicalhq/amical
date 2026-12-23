import { Node } from '@tiptap/pm/model';
import { prosemirrorToYXmlFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { noteSchema } from './blocks.js';
import { markdownToNote, noteToMarkdown, storable, type NoteNode } from './markdown.js';

/** The field that TipTap's Collaboration extension uses by default. */
const FIELD = 'default';
/** The map with the title and the icon. */
export const NOTE_META_FIELD = 'meta';

const contentOf = (doc: Y.Doc) => doc.getXmlFragment(FIELD);

export interface NoteMeta {
  title: string;
  icon: string | null;
}

/** A document without a title or an icon is correct: they are empty. */
export function readNoteMeta(doc: Y.Doc): NoteMeta {
  const meta = doc.getMap(NOTE_META_FIELD);
  const [title, icon] = [meta.get('title'), meta.get('icon')];
  return {
    title: typeof title === 'string' ? storable(title) : '',
    icon: typeof icon === 'string' ? storable(icon) : null,
  };
}

/**
 * Writes only what is different. A value that is written again would win over a new title of another
 * device.
 */
export function setNoteMeta(doc: Y.Doc, next: Partial<NoteMeta>): void {
  const old = readNoteMeta(doc);
  const meta = doc.getMap(NOTE_META_FIELD);
  doc.transact(() => {
    if (next.title !== undefined && next.title !== old.title) meta.set('title', next.title);
    if (next.icon !== undefined && next.icon !== old.icon) meta.set('icon', next.icon);
  });
}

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
  if (names.some(name => name !== FIELD && name !== NOTE_META_FIELD)) {
    throw new Error('Unknown field in the note document');
  }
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

function noteOf(markdown: string): Node {
  const note = markdownToNote(markdown);
  // An editor shows a paragraph for an empty note. With one in the document it has nothing to add.
  if (!note.content?.length) note.content = [{ type: 'paragraph' }];
  return Node.fromJSON(noteSchema, note);
}

function newDoc(note: Node, meta: Partial<NoteMeta>): Uint8Array {
  const doc = new Y.Doc();
  prosemirrorToYXmlFragment(note, contentOf(doc));
  setNoteMeta(doc, meta);
  return Y.encodeStateAsUpdate(doc);
}

/**
 * A new document from Markdown. Never merge two documents from two calls, also not for the same
 * Markdown: the text would be there two times.
 */
export function createNoteDoc(markdown: string, meta: Partial<NoteMeta> = {}): Uint8Array {
  return newDoc(noteOf(markdown), meta);
}

/** A new document with the Markdown as plain text, for Markdown that takes too long to read. */
export function createPlainNoteDoc(markdown: string, meta: Partial<NoteMeta> = {}): Uint8Array {
  const content = [{ type: 'text', text: markdown }];
  const note = { type: 'doc', content: [{ type: 'codeBlock', content }] };
  return newDoc(Node.fromJSON(noteSchema, note), meta);
}

/**
 * Puts Markdown from an app without documents into a document. Equal blocks stay as they are, so an
 * edit that another device did not send yet can still be merged. `markdown` is null if the text is the
 * same: a document can have more than its Markdown, for example empty lines. Throws when the document
 * cannot be read.
 */
export function updateNoteDoc(
  state: Uint8Array,
  markdown: string | null,
  meta: Partial<NoteMeta>
): Uint8Array {
  const doc = load(state);
  if (markdown !== null) {
    const note = noteOf(markdown);
    doc.transact(() => prosemirrorToYXmlFragment(note, contentOf(doc)));
  }
  setNoteMeta(doc, meta);
  read(doc);
  return Y.encodeStateAsUpdate(doc);
}

const toMarkdown = (note: Node) => noteToMarkdown(note.toJSON() as NoteNode);

/** Throws when the document cannot be read. */
export function noteDocToMarkdown(state: Uint8Array): string {
  return toMarkdown(read(load(state)));
}

export interface MergedNoteDoc extends NoteMeta {
  state: Uint8Array;
  /** Null when the content did not change. */
  markdown: string | null;
  /**
   * Whether the document is different from `stored`. The content can be the same: an undo of a delete
   * makes a paragraph again, and text that a device types into the old one is lost.
   */
  isChanged: boolean;
  /** Whether the result has something that `incoming` does not have. */
  isIncomingBehind: boolean;
}

/**
 * Merges `incoming` into `stored`. Both are full states of the same document; `stored` is null for
 * a new document. Throws when the result cannot be read.
 */
export function mergeNoteDocs(stored: Uint8Array | null, incoming: Uint8Array): MergedNoteDoc {
  const doc = stored ? load(stored) : new Y.Doc();
  const before = stored ? { note: read(doc), snapshot: Y.snapshot(doc) } : null;
  Y.applyUpdate(doc, incoming);
  let note: Node;
  try {
    note = read(doc);
  } catch {
    doc.transact(() => repair(contentOf(doc)));
    note = read(doc);
  }
  const snapshot = Y.snapshot(doc);
  return {
    state: Y.encodeStateAsUpdate(doc),
    markdown: before && note.eq(before.note) ? null : toMarkdown(note),
    isChanged: !before || !Y.equalSnapshots(before.snapshot, snapshot),
    ...readNoteMeta(doc),
    isIncomingBehind: !Y.equalSnapshots(snapshot, Y.snapshot(load(incoming))),
  };
}
