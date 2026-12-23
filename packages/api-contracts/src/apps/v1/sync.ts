import { z } from 'zod';

/**
 * Collection sync contracts.
 *
 * The server owns conflict ordering through a server-generated sync version. Clients
 * send whole desired states and the last server version they observed; client
 * clocks never participate in conflict resolution.
 */

export const SYNC_SCOPES = {
  user: 'user',
  org: 'org',
} as const;
export const SyncScopeTypeSchema = z.enum(['user', 'org']);
export type SyncScopeType = z.infer<typeof SyncScopeTypeSchema>;

export const SYNC_LIMITS = {
  maxPushBatch: 100,
  maxPushBytes: 512 * 1024,
  defaultPullLimit: 200,
  maxPullLimit: 500,
  maxPullBytes: 512 * 1024,
} as const;

export const NOTE_SYNC_LIMITS = {
  maxPayloadBytes: 128 * 1024,
  // Applies to the whole push when it contains a note, including tombstones.
  // Three full canonical note conflicts still fit within 512 KiB.
  maxPushBatch: 3,
  maxPullLimit: 20,
} as const;

// The bootstrap has the limit that counts: the server can raise it, so an app must not use this
// number instead. A push holds one such item, about 350 KiB of document in base64.
const DOC_MAX_PAYLOAD_BYTES = 480 * 1024;

export function isSyncScopeType(value: string): value is SyncScopeType {
  return Object.hasOwn(SYNC_SCOPES, value);
}

const SyncCursorSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const isPostgresCompatibleString = (value: string) => {
  if (value.includes('\0')) return false;

  for (let index = 0; index < value.length; index++) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const nextCodeUnit = value.charCodeAt(index + 1);
      if (index + 1 >= value.length || nextCodeUnit < 0xdc00 || nextCodeUnit > 0xdfff) {
        return false;
      }
      index++;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }

  return true;
};

const SyncKeyTextSchema = z
  .string()
  .min(1)
  .max(60)
  .refine(isPostgresCompatibleString, 'must be well-formed Unicode without null characters');
// Stored rows can hold a blank key, so the payload schemas do not apply this check.
export const SyncKeySchema = SyncKeyTextSchema.refine(
  value => value.trim().length > 0,
  'must not be blank'
);
export const SyncOptionalTextSchema = z
  .string()
  .max(4000)
  .refine(isPostgresCompatibleString, 'must be well-formed Unicode without null characters');
export const SyncRequiredTextSchema = z
  .string()
  .min(1)
  .max(4000)
  .refine(isPostgresCompatibleString, 'must be well-formed Unicode without null characters');

export const VocabularyPayloadSchema = z
  .object({
    word: SyncKeyTextSchema,
    replacement: SyncOptionalTextSchema.nullable().default(null),
  })
  .strict();
export type VocabularyPayloadInput = z.input<typeof VocabularyPayloadSchema>;
export type VocabularyPayload = z.output<typeof VocabularyPayloadSchema>;

export const SnippetPayloadSchema = z
  .object({
    trigger: SyncKeyTextSchema,
    content: SyncRequiredTextSchema,
  })
  .strict();
export type SnippetPayloadInput = z.input<typeof SnippetPayloadSchema>;
export type SnippetPayload = z.output<typeof SnippetPayloadSchema>;

const NoteTextSchema = z
  .string()
  .refine(isPostgresCompatibleString, 'must be well-formed Unicode without null characters');
const NoteBodySchema = z
  .object({
    format: z.literal('markdown'),
    content: NoteTextSchema.max(NOTE_SYNC_LIMITS.maxPayloadBytes),
  })
  .strict();
const NotePayloadObjectSchema = z
  .object({
    schemaVersion: z.literal(1),
    title: NoteTextSchema.max(1024),
    icon: NoteTextSchema.max(64).nullable(),
    body: NoteBodySchema,
    // Display metadata only; client clocks never order sync writes.
    createdAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    updatedAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  })
  .strict();

// Count serialized UTF-8 without requiring Node Buffer or a TextEncoder polyfill
// in clients. JSON.stringify also accounts for quotes and escaped controls.
function jsonFits(payload: unknown, maxBytes: number): boolean {
  const json = JSON.stringify(payload);
  // A UTF-16 unit takes 1 to 3 UTF-8 bytes (a surrogate pair: 4 bytes for 2 units).
  if (json.length > maxBytes) return false;
  if (json.length * 3 <= maxBytes) return true;
  let bytes = 0;
  for (const character of json) {
    const code = character.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes > maxBytes) return false;
  }
  return true;
}
const notePayloadFits = (payload: z.infer<typeof NotePayloadObjectSchema>) =>
  jsonFits(payload, NOTE_SYNC_LIMITS.maxPayloadBytes);
const noteSizeMessage = `note payload must be at most ${NOTE_SYNC_LIMITS.maxPayloadBytes} UTF-8 JSON bytes`;
export const NotePayloadSchema = NotePayloadObjectSchema.refine(notePayloadFits, noteSizeMessage);
export type NotePayloadInput = z.input<typeof NotePayloadSchema>;
export type NotePayload = z.output<typeof NotePayloadSchema>;

const NOTE_ID = 'nt_[a-z][a-z0-9]{23}';
const SKILL_ID = '[a-z][a-z0-9_]{0,63}';

/** A note's sync ID, in lowercase. Checked, never transformed. */
export const NoteIdSchema = z
  .string()
  .regex(new RegExp(`^${NOTE_ID}$`), 'must be "nt_" and a 24-character CUID2');
/** A client-made UUID in lowercase. Checked, never transformed. */
export const LowercaseUuidSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    'must be a lowercase UUID'
  );

/**
 * Language of an AI result: `auto`, or a language tag in canonical case: language, optional
 * script, optional region (`en`, `pt-BR`, `zh-Hant`, `zh-Hant-TW`, `es-419`). The fixed case
 * keeps `pt-BR` and `pt-br` from being two values; it does not make `zh-TW` and `zh-Hant`
 * one value, so clients must offer the same list of languages.
 */
export const NoteViewLanguageSchema = z
  .string()
  .regex(
    /^(?:auto|[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|[0-9]{3}))?)$/,
    'must be "auto" or a language tag such as "en", "pt-BR" or "zh-Hant"'
  );

/**
 * The id of the AI skill that makes a view: lowercase letters, digits and `_`. Released apps
 * accept ids they do not know (later skills, user-made skills) and keep such views editable.
 */
export const NoteSkillIdSchema = z
  .string()
  .regex(new RegExp(`^${SKILL_ID}$`), 'must be lowercase letters, digits and "_"');
export const NOTE_SKILL_IDS = { summary: 'summary' } as const;

/**
 * A Yjs document as an app sends it, in the collections `note_v2` and `note_view`. The server merges the
 * edits of a document. These rules are for both collections, and the comment of each payload has the
 * others.
 *
 * An app starts with a collection when the bootstrap lists it, and never goes back, also if the list
 * does not have it any more.
 *
 * Push:
 * - An edit has no version check. An `ok` result has the merged item in `canonical` if it differs from
 *   what the app sent. Without it the app keeps its own document.
 * - An edit that is newer than the push stays, and the app ignores a `canonical` with the docId that it
 *   sent: the reply to the next push has the rest.
 * - A delete always wins. An edit of a deleted item gets a `version_conflict` with the deleted item.
 * - After an `error` the app keeps its document, and sends it again with the next edit.
 *
 * Pull:
 * - An app ignores an item with a version that it has already, except if it has no document of it yet.
 * - A pull must not replace a document with an edit that the server does not have. The reply to the next
 *   push has what the app missed.
 * - So an app never pulls and pushes at the same time: it uses each reply before the next request.
 *
 * Documents:
 * - Never merge two documents with different docIds: the text would be there two times. If a reply has
 *   another docId than the push, or a pull has another one than the app, the app takes that document and
 *   drops its own, also with an edit that the server does not have. The same for a deleted item.
 * - The server makes the document of a text that it has as Markdown, and a pull brings it, with the
 *   version that the item already has.
 * - An app that does not know the `format` of a document shows the Markdown in `body`, and does not edit
 *   the item.
 */
const SentDocSchema = z
  .object({
    docId: LowercaseUuidSchema,
    /** The lowest format that has all blocks of the document. Raise it only for a newer block. */
    format: z.number().int().positive(),
    /** The full Yjs state, as an update in the v1 encoding. */
    state: z.base64(),
  })
  .strict();
const StoredDocSchema = z
  .object({ docId: z.string(), format: z.number(), state: z.string() })
  .strip();
const StoredBodySchema = z.object({ format: z.string(), content: z.string() }).strip();

/**
 * A note as a Yjs document (collection `note_v2`). It has the same ids as `note`, and both are views
 * of the same notes: an edit in one arrives in the other with the same version. The text is in the
 * document, and the title (up to 1024 characters) and the icon (up to 64) are in its map `meta`.
 *
 * The rules of SentDocSchema, and:
 * - A new document never replaces the one of the server, and a deleted note stays deleted. So the server
 *   ignores `expectedSyncVersion`.
 * - An app makes a document only for a new note.
 * - The note must also fit into NotePayloadSchema, for apps with only Markdown. Else the push gets an
 *   `error`.
 *
 * From `note` to `note_v2`:
 * - A note with a document syncs as `note_v2`, and a note without one as `note`.
 * - A note that is open can change over at once. The app puts an unsaved edit into the document as
 *   Markdown.
 * - A note with a waiting Markdown edit changes over later: the app pushes the edit as `note`, and the
 *   next change of the note brings the document.
 */
export const NoteV2PayloadSchema = z
  .object({
    doc: SentDocSchema,
    createdAtMs: SyncCursorSchema,
  })
  .strict();
export type NoteV2Payload = z.output<typeof NoteV2PayloadSchema>;

/**
 * A stored note as the server returns it. The server reads the title, the icon and the Markdown from
 * the document.
 */
export const NoteV2ResponsePayloadSchema = z
  .object({
    doc: StoredDocSchema,
    title: z.string(),
    icon: z.string().nullable(),
    body: StoredBodySchema,
    createdAtMs: z.number(),
    updatedAtMs: z.number(),
  })
  .strip();
export type NoteV2ResponsePayload = z.output<typeof NoteV2ResponsePayloadSchema>;

/**
 * An AI view of a note as a Yjs document (collection `note_view`): one per note and skill, the summary
 * in v1. Its syncId has the note and the skill (noteViewSyncId).
 *
 * The rules of SentDocSchema, and a view can get a new text. A new text is a new document, which replaces
 * the old one:
 * - The server writes the result of an AI run (notes contract). The next reply or pull brings it.
 * - An app makes a document only for a text that was made on the device, also after a delete.
 * - `expectedSyncVersion` counts only for such a new document. It is the version of the last reply, or
 *   of the last pulled item that the app took, or null if there was none. The document is stored if the
 *   server still has this version. Else the result has the item of the server: in `canonical` of an
 *   `ok` result with `applied: false`, or in a `version_conflict` if the view is deleted.
 * - So never use the version of an item that the app did not take, and never send a document again
 *   after another one replaced it on the server. The old text would replace the new one.
 * - After a lost reply the app sends the same push again, before a new document and before the next
 *   pull. Else it gets its own old document back, and drops the new one.
 * - `language` and `createdAtMs` count only for a new document. An edit does not change them.
 *
 * Do not push a view of a deleted note, and drop one that a pull brings. A deleted note deletes its
 * views, and a pull does not report them one by one. A push gets a `version_conflict` with a deleted
 * item.
 */
export const NoteViewPayloadSchema = z
  .object({
    doc: SentDocSchema,
    language: NoteViewLanguageSchema,
    createdAtMs: SyncCursorSchema,
  })
  .strict();
export type NoteViewPayload = z.output<typeof NoteViewPayloadSchema>;

/** A stored view as the server returns it. The server reads the Markdown from the document. */
export const NoteViewResponsePayloadSchema = z
  .object({
    doc: StoredDocSchema,
    language: z.string(),
    body: StoredBodySchema,
    /** The AI run of the server that the text came from, also after an edit. Null for other texts. */
    generationId: z.string().nullable(),
    createdAtMs: z.number(),
    updatedAtMs: z.number(),
  })
  .strip();
export type NoteViewResponsePayload = z.output<typeof NoteViewResponsePayloadSchema>;

const NoteResponsePayloadSchema = NotePayloadObjectSchema.strip()
  .extend({ body: NoteBodySchema.strip() })
  .refine(notePayloadFits, noteSizeMessage);

const lowercaseId = (form: RegExp, message: string) =>
  z
    .string()
    .transform(value => value.toLowerCase())
    .pipe(z.string().regex(form, message));
const ItemSyncIdSchema = lowercaseId(
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?:nt|voc|snp)_[a-z][a-z0-9]{23})$/,
  'must be a UUID or a full prefixed CUID2'
);
const NoteViewSyncIdSchema = lowercaseId(
  new RegExp(`^${NOTE_ID}\\.${SKILL_ID}$`),
  'must be "<note id>.<skill id>"'
);
/** The syncId of the view of a note and skill. */
export const noteViewSyncId = (noteId: string, skillId: string) => `${noteId}.${skillId}`;
export function parseNoteViewSyncId(syncId: string): { noteId: string; skillId: string } {
  const [noteId = '', skillId = ''] = syncId.split('.');
  return { noteId, skillId };
}

export const SyncVersionSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const SyncPushMutationBaseSchema = z.object({
  scopeId: z.string().min(1),
  expectedSyncVersion: SyncVersionSchema.nullable(),
});

function defineCollection<
  const Name extends string,
  const Scopes extends readonly [SyncScopeType, ...SyncScopeType[]],
  Send extends z.ZodType,
  Receive extends z.ZodType,
  Key extends ((payload: z.output<Send>) => string) | undefined = undefined,
>(
  name: Name,
  definition: {
    /** What a client uploads. Strict. */
    send: Send;
    /** What the server returns. Ignores unknown fields, so released clients keep working. */
    receive: Receive;
    scopes: Scopes;
    /**
     * Only for large items: lowers the push and pull limits. `send` refuses more bytes, except for
     * documents: there only `maxPushBytes` stops a push.
     */
    maxItemBytes?: number;
    /** A value that only one live item in a scope can have. The latest change that uses it wins. */
    key?: Key;
    /** The form of the ids. The default is a UUID or a prefixed CUID2. */
    syncId?: z.ZodType<string, string>;
  }
) {
  const syncId = definition.syncId ?? ItemSyncIdSchema;
  return {
    scopes: definition.scopes as readonly SyncScopeType[],
    maxItemBytes: definition.maxItemBytes,
    key: definition.key as Key,
    syncId,
    send: definition.send,
    pushMutation: SyncPushMutationBaseSchema.extend({
      collection: z.literal(name),
      scopeType: z.enum(definition.scopes),
      syncId,
      payload: definition.send.nullable(),
    }).strict(),
    canonicalItem: z
      .object({
        collection: z.literal(name),
        syncId,
        syncVersion: SyncVersionSchema,
        payload: definition.receive.nullable(),
      })
      .strip(),
  };
}

/**
 * One definition per collection. Every schema, limit and rule of a collection comes from here.
 *
 * A new collection uses UUID sync ids, adds its id prefix to ItemSyncIdSchema, or gives its own form
 * in `syncId`. If it allows only one item per X, it derives its syncId from X and needs no key.
 */
export const SYNC_COLLECTION_DEFINITIONS = {
  vocabulary: defineCollection('vocabulary', {
    send: VocabularyPayloadSchema,
    receive: VocabularyPayloadSchema.strip(),
    scopes: ['user', 'org'],
    key: (payload: VocabularyPayload) => payload.word,
  }),
  snippet: defineCollection('snippet', {
    send: SnippetPayloadSchema,
    receive: SnippetPayloadSchema.strip(),
    scopes: ['user', 'org'],
    key: (payload: SnippetPayload) => payload.trigger,
  }),
  note: defineCollection('note', {
    send: NotePayloadSchema,
    receive: NoteResponsePayloadSchema,
    scopes: ['user'],
    maxItemBytes: NOTE_SYNC_LIMITS.maxPayloadBytes,
  }),
  note_view: defineCollection('note_view', {
    send: NoteViewPayloadSchema,
    receive: NoteViewResponsePayloadSchema,
    scopes: ['user'],
    maxItemBytes: DOC_MAX_PAYLOAD_BYTES,
    syncId: NoteViewSyncIdSchema,
  }),
  note_v2: defineCollection('note_v2', {
    send: NoteV2PayloadSchema,
    receive: NoteV2ResponsePayloadSchema,
    scopes: ['user'],
    maxItemBytes: DOC_MAX_PAYLOAD_BYTES,
  }),
};

type SyncCollectionDefinitions = typeof SYNC_COLLECTION_DEFINITIONS;
export type SyncCollection = keyof SyncCollectionDefinitions;
type AnyDefinition = SyncCollectionDefinitions[SyncCollection];

export const SyncCollectionSchema = z.enum(
  Object.keys(SYNC_COLLECTION_DEFINITIONS) as [SyncCollection, ...SyncCollection[]]
);
export const SYNC_COLLECTIONS = SyncCollectionSchema.enum;

export function isSyncCollection(value: string): value is SyncCollection {
  return Object.hasOwn(SYNC_COLLECTION_DEFINITIONS, value);
}

/** The schema that `pick` takes from each definition, typed as a union over the collections. */
function schemaOfEach<Schema>(pick: (definition: AnyDefinition) => Schema) {
  return Object.values(SYNC_COLLECTION_DEFINITIONS).map(pick) as [Schema, ...Schema[]];
}

/** The id of an item of any collection. */
export const SyncIdSchema = z.union(
  schemaOfEach(definition => definition.syncId),
  { error: 'syncId has no known form' }
);
export type SyncId = z.infer<typeof SyncIdSchema>;

/** Push and pull limits of one collection. */
export function syncCollectionLimits(collection: SyncCollection): {
  maxPushBatch: number;
  maxPullLimit: number;
} {
  const { maxItemBytes } = SYNC_COLLECTION_DEFINITIONS[collection];
  if (maxItemBytes === undefined) {
    return { maxPushBatch: SYNC_LIMITS.maxPushBatch, maxPullLimit: SYNC_LIMITS.maxPullLimit };
  }
  return {
    // A conflict returns the full server item, also for a tombstone, so this many full items
    // plus their envelopes must stay below the push size.
    maxPushBatch: Math.ceil(SYNC_LIMITS.maxPushBytes / maxItemBytes) - 1,
    maxPullLimit: NOTE_SYNC_LIMITS.maxPullLimit,
  };
}

/** The most mutations that one push with these collections can have. */
export function maxPushBatchFor(collections: readonly SyncCollection[]): number {
  return Math.min(
    SYNC_LIMITS.maxPushBatch,
    ...collections.map(collection => syncCollectionLimits(collection).maxPushBatch)
  );
}

export const SyncPayloadSchema = z.union(schemaOfEach(definition => definition.send));
export type SyncPayloadInput = z.input<AnyDefinition['send']>;
export type SyncPayload = z.output<AnyDefinition['send']>;

const keyOf = (collection: SyncCollection, payload: SyncPayload): string | null => {
  const key = SYNC_COLLECTION_DEFINITIONS[collection].key as
    | ((value: SyncPayload) => string)
    | undefined;
  return key ? key(payload) : null;
};

type SyncKeyOf<Collection extends SyncCollection> = Collection extends SyncCollection
  ? SyncCollectionDefinitions[Collection]['key'] extends undefined
    ? null
    : string
  : never;

/** Keys preserve case/whitespace. A collection with no key returns null; use its syncId. */
export function deriveSyncKey<Collection extends SyncCollection>(
  collection: Collection,
  payload: z.output<SyncCollectionDefinitions[Collection]['send']>
): SyncKeyOf<Collection>;
export function deriveSyncKey(collection: SyncCollection, payload: SyncPayload): string | null {
  return keyOf(collection, SYNC_COLLECTION_DEFINITIONS[collection].send.parse(payload));
}

export type ParsedSyncPayload =
  | { ok: true; payload: SyncPayload; key: string | null }
  | { ok: false; error: string };

export function parseSyncPayload(collection: SyncCollection, raw: unknown): ParsedSyncPayload {
  const parsed = SYNC_COLLECTION_DEFINITIONS[collection].send.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map(issue => `${issue.path.join('.') || 'payload'}: ${issue.message}`)
      .join('; ');
    return { ok: false, error: issues };
  }

  const key = keyOf(collection, parsed.data);
  if (key !== null && !key.trim())
    return { ok: false, error: `${collection} key must not be blank` };
  return { ok: true, payload: parsed.data, key };
}

export const SyncPushMutationSchema = z.discriminatedUnion(
  'collection',
  schemaOfEach(definition => definition.pushMutation)
);
export type SyncPushMutation = z.input<typeof SyncPushMutationSchema>;
export type ParsedSyncPushMutation = z.output<typeof SyncPushMutationSchema>;

export const SyncPushRequestSchema = z
  .object({
    mutations: z.array(SyncPushMutationSchema).max(SYNC_LIMITS.maxPushBatch),
  })
  .strict()
  .refine(
    ({ mutations }) =>
      mutations.length <= maxPushBatchFor(mutations.map(mutation => mutation.collection)),
    'too many mutations for a push with large items'
  );
export type SyncPushRequest = z.input<typeof SyncPushRequestSchema>;
export type ParsedSyncPushRequest = z.output<typeof SyncPushRequestSchema>;

export const SyncCanonicalItemSchema = z.discriminatedUnion(
  'collection',
  schemaOfEach(definition => definition.canonicalItem)
);
export type SyncCanonicalItem = z.infer<typeof SyncCanonicalItemSchema>;

export const SyncPushResultSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('ok'),
      syncId: SyncIdSchema,
      syncVersion: SyncVersionSchema,
      applied: z.boolean(),
      /** Only for a collection whose items the server merges: the item, if the app must take it. */
      canonical: SyncCanonicalItemSchema.optional(),
    })
    .strip(),
  z
    .object({
      status: z.literal('conflict'),
      // The server no longer sends duplicate_key_conflict or conflictingItem: the latest change
      // that uses a key wins. They stay until released clients have no code for them.
      reason: z.enum(['version_conflict', 'duplicate_key_conflict']),
      syncId: SyncIdSchema,
      canonical: SyncCanonicalItemSchema.nullable(),
      conflictingItem: SyncCanonicalItemSchema.optional(),
    })
    .strip(),
  z
    .object({
      syncId: SyncIdSchema.nullable(),
      status: z.literal('error'),
      reason: z.enum(['unauthorized_scope', 'invalid_payload', 'invalid_mutation']),
      message: z.string(),
    })
    .strip(),
]);
export type SyncPushResult = z.infer<typeof SyncPushResultSchema>;

export const SyncPushResponseSchema = z.object({ results: z.array(SyncPushResultSchema) }).strip();
export type SyncPushResponse = z.infer<typeof SyncPushResponseSchema>;

/** The limits of a collection with documents, under the name of the collection. */
const DocLimitsSchema = z
  .object({
    /** The highest format of a document that the server can read. */
    format: z.number().int().positive(),
    maxPayloadBytes: z.number().int().positive(),
    maxPushBatch: z.number().int().positive(),
    maxPullLimit: z.number().int().positive(),
  })
  .strip();

export const SyncBootstrapResponseSchema = z
  .object({
    scopes: z.array(
      z
        .object({
          scopeType: SyncScopeTypeSchema,
          scopeId: z.string().min(1),
          role: z.string().nullable(),
          canWrite: z.boolean(),
          latestSyncVersion: SyncCursorSchema,
        })
        .strip()
    ),
    capabilities: z
      .object({
        collections: z.array(z.string().min(1)),
        maxPushBatch: z.number().int().positive(),
        maxPushBytes: z.number().int().positive(),
        defaultPullLimit: z.number().int().positive(),
        maxPullLimit: z.number().int().positive(),
        /** A page can be larger: each collection gives at least its first item. */
        maxPullBytes: z.number().int().positive(),
        oneScopePerPush: z.boolean(),
        note: z
          .object({
            scopeType: z.literal('user'),
            maxPayloadBytes: z.number().int().positive(),
            maxPushBatch: z.number().int().positive(),
            maxPullLimit: z.number().int().positive(),
          })
          .strip()
          .optional(),
        note_v2: DocLimitsSchema.optional(),
        note_view: DocLimitsSchema.optional(),
      })
      .strip(),
  })
  .strip();
export type SyncBootstrapResponse = z.infer<typeof SyncBootstrapResponseSchema>;

export const SyncPullCollectionRequestSchema = z
  .object({
    collection: SyncCollectionSchema,
    cursor: SyncCursorSchema,
    limit: z
      .number()
      .int()
      .min(1)
      .max(SYNC_LIMITS.maxPullLimit)
      .optional()
      .default(SYNC_LIMITS.defaultPullLimit),
  })
  .strict();
export type SyncPullCollectionRequest = z.input<typeof SyncPullCollectionRequestSchema>;
export type ParsedSyncPullCollectionRequest = z.output<typeof SyncPullCollectionRequestSchema>;

const SyncPullCollectionsQuerySchema = z
  .string()
  .transform((raw, context) => {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      context.addIssue({ code: 'custom', message: 'collections must be valid JSON' });
      return z.NEVER;
    }
  })
  .pipe(
    z
      .array(SyncPullCollectionRequestSchema)
      .min(1)
      .max(Object.keys(SYNC_COLLECTIONS).length)
      .superRefine((collections, context) => {
        const seen = new Set<SyncCollection>();
        collections.forEach((request, index) => {
          if (seen.has(request.collection)) {
            context.addIssue({
              code: 'custom',
              path: [index, 'collection'],
              message: 'collection must be requested at most once',
            });
          }
          seen.add(request.collection);
        });
      })
  );

export const SyncPullQuerySchema = z
  .object({
    scopeType: SyncScopeTypeSchema,
    scopeId: z.string().min(1),
    collections: SyncPullCollectionsQuerySchema,
  })
  .strict();
export type SyncPullQuery = z.input<typeof SyncPullQuerySchema>;
export type ParsedSyncPullQuery = z.output<typeof SyncPullQuerySchema>;

export const SyncPullResponseSchema = z
  .object({
    scopeType: SyncScopeTypeSchema,
    scopeId: z.string().min(1),
    collections: z.array(
      z
        .object({
          collection: SyncCollectionSchema,
          items: z.array(SyncCanonicalItemSchema),
          cursor: SyncCursorSchema,
          hasMore: z.boolean(),
        })
        .strip()
    ),
  })
  .strip();
export type SyncPullResponse = z.infer<typeof SyncPullResponseSchema>;
