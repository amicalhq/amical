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

export function isSyncScopeType(value: string): value is SyncScopeType {
  return Object.hasOwn(SYNC_SCOPES, value);
}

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
function notePayloadFits(payload: z.infer<typeof NotePayloadObjectSchema>): boolean {
  let bytes = 0;
  for (const character of JSON.stringify(payload)) {
    const code = character.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes > NOTE_SYNC_LIMITS.maxPayloadBytes) return false;
  }
  return true;
}
const noteSizeMessage = `note payload must be at most ${NOTE_SYNC_LIMITS.maxPayloadBytes} UTF-8 JSON bytes`;
export const NotePayloadSchema = NotePayloadObjectSchema.refine(notePayloadFits, noteSizeMessage);
export type NotePayloadInput = z.input<typeof NotePayloadSchema>;
export type NotePayload = z.output<typeof NotePayloadSchema>;

const NoteResponsePayloadSchema = NotePayloadObjectSchema.strip()
  .extend({ body: NoteBodySchema.strip() })
  .refine(notePayloadFits, noteSizeMessage);

const SYNC_ID_RE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?:nt|voc|snp)_[a-z][a-z0-9]{23})$/;
export const SyncIdSchema = z
  .string()
  .transform(value => value.toLowerCase())
  .pipe(z.string().regex(SYNC_ID_RE, 'syncId must be a UUID or a full prefixed CUID2'));
export type SyncId = z.infer<typeof SyncIdSchema>;
const SyncVersionSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const SyncCursorSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const SyncPushMutationBaseSchema = z.object({
  scopeId: z.string().min(1),
  expectedSyncVersion: SyncVersionSchema.nullable(),
});

const SyncCanonicalItemBaseSchema = z.object({
  syncId: SyncIdSchema,
  syncVersion: SyncVersionSchema,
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
    /** Only for large items: lowers the push and pull limits. `send` must refuse more bytes. */
    maxItemBytes?: number;
    /** A value that only one live item in a scope can have. The latest change that uses it wins. */
    key?: Key;
    /** A stricter id than SyncIdSchema. */
    syncId?: z.ZodType<string, string>;
  }
) {
  const syncId = definition.syncId ?? SyncIdSchema;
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
    canonicalItem: SyncCanonicalItemBaseSchema.extend({
      collection: z.literal(name),
      payload: definition.receive.nullable(),
    }).strip(),
  };
}

/**
 * One definition per collection. Every schema, limit and rule of a collection comes from here.
 *
 * A new collection uses UUID sync ids, or adds its id prefix to SYNC_ID_RE. If it allows only one
 * item per X, it derives its syncId from X and needs no key.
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
        /** Only when this user can have notes as Yjs documents (sync-doc.ts). */
        noteDoc: z
          .object({
            /** The highest set of blocks that the server can read. */
            format: z.number().int().positive(),
            maxStateBytes: z.number().int().positive(),
          })
          .strip()
          .optional(),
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
