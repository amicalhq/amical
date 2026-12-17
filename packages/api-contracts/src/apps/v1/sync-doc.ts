import { z } from 'zod';
import { NotePayloadSchema, SYNC_COLLECTION_DEFINITIONS } from './sync.js';

/**
 * The Yjs document of a note, or of an AI view of a note: POST /apps/v1/sync/doc.
 *
 * One request sends and receives. An app sends its full document, the server merges it and returns
 * the full result. The title and the icon are not in the document: the last one that the server
 * receives stays. The item keeps the same text as Markdown, for lists and for apps that do not know
 * documents.
 *
 * An app can create a note with a request. It never creates a view or its document: it pushes the
 * view as Markdown (or the server writes it), and then asks with `doc: null`.
 *
 * Rules for an app:
 * - Never merge two documents with different docIds. The text would be there two times.
 * - Send one request at a time.
 * - Handle a `status` that it does not know as `wait`. SyncDocResponseSchema refuses such a reply,
 *   so look at the status first.
 * - Do not send a document above `capabilities.noteDoc.maxStateBytes` of the bootstrap. Ask with
 *   `doc: null` and no title or icon instead, and handle the `item` of the reply as for
 *   `use_markdown`.
 */

export const NOTE_DOC_LIMITS = {
  // Apps read this from the bootstrap, so it can change. Above about 750 KiB the route also needs a
  // higher bodyLimit.
  maxStateBytes: 512 * 1024,
} as const;

const NoteDocSchema = z.object({
  docId: z.guid().toLowerCase(),
  /** The full Yjs state, as an update in the v1 encoding. */
  state: z.base64(),
});

/** The highest set of blocks that an app knows, or that a document uses. */
const NoteDocFormatSchema = z.number().int().positive();

const SyncDocRequestBaseSchema = z.object({
  scopeType: z.literal('user'),
  scopeId: z.string().min(1),
  /** Null asks for the document of an item that the app has only as Markdown. */
  doc: NoteDocSchema.strict().nullable(),
  format: NoteDocFormatSchema,
});

export const SyncDocRequestSchema = z.discriminatedUnion('collection', [
  SyncDocRequestBaseSchema.extend({
    collection: z.literal('note'),
    syncId: SYNC_COLLECTION_DEFINITIONS.note.syncId,
    /** Only with a change that the server does not have. A note that is new to the server has both. */
    title: NotePayloadSchema.shape.title.optional(),
    icon: NotePayloadSchema.shape.icon.optional(),
    /** Only for a note that is new to the server. */
    createdAtMs: NotePayloadSchema.shape.createdAtMs.optional(),
    updatedAtMs: NotePayloadSchema.shape.updatedAtMs.optional(),
  }).strict(),
  SyncDocRequestBaseSchema.extend({
    collection: z.literal('note_view'),
    syncId: SYNC_COLLECTION_DEFINITIONS.note_view.syncId,
  }).strict(),
]);
export type SyncDocRequest = z.input<typeof SyncDocRequestSchema>;
export type ParsedSyncDocRequest = z.output<typeof SyncDocRequestSchema>;

/** The item as the server has it now. */
const ItemSchema = z.discriminatedUnion('collection', [
  SYNC_COLLECTION_DEFINITIONS.note.canonicalItem,
  SYNC_COLLECTION_DEFINITIONS.note_view.canonicalItem,
]);
const StoredNoteDocSchema = NoteDocSchema.extend({ format: NoteDocFormatSchema }).strip();

export const SyncDocResponseSchema = z.discriminatedUnion('status', [
  /** The document of the app is merged into `doc`, or the app had no document. */
  z.object({ status: z.literal('ok'), doc: StoredNoteDocSchema, item: ItemSchema }).strip(),
  /** The server has another document for this item. Nothing is merged. */
  z.object({ status: z.literal('replaced'), doc: StoredNoteDocSchema, item: ItemSchema }).strip(),
  /** The document has blocks that this app does not know. With the same docId it is merged. */
  z
    .object({
      status: z.literal('newer_format'),
      doc: StoredNoteDocSchema.omit({ state: true }),
      item: ItemSchema,
    })
    .strip(),
  /**
   * Sync this item as Markdown: documents are off, or the server cannot use this one. Nothing is
   * stored. `item` is null if the server does not have the item.
   */
  z.object({ status: z.literal('use_markdown'), item: ItemSchema.nullable() }).strip(),
  /** The item is deleted, or it is a view of a deleted note. */
  z.object({ status: z.literal('deleted'), item: ItemSchema }).strip(),
  /** Keep the document and ask again later. Nothing is stored. */
  z.object({ status: z.literal('wait') }).strip(),
  /** This user may not open the item. */
  z.object({ status: z.literal('no_access') }).strip(),
]);
export type SyncDocResponse = z.infer<typeof SyncDocResponseSchema>;
