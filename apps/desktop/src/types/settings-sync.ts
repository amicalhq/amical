import {
  SYNC_COLLECTION_DEFINITIONS,
  SyncPullCollectionRequestSchema,
  SyncPullQuerySchema,
  SyncPushMutationSchema,
  syncCollectionLimits,
  type SyncCollection as ContractSyncCollection,
  type SyncCanonicalItem,
  type SyncPayload,
  type SyncScopeType,
} from "@amical/api-contracts/apps/v1";
import { z } from "zod";
import type { SyncCollection } from "../constants/sync-collections";

export function collectionSupportsScope(
  collection: ContractSyncCollection,
  scopeType: SyncScopeType,
): boolean {
  return SYNC_COLLECTION_DEFINITIONS[collection].scopes.includes(scopeType);
}

/** The name that only one item in a scope can have, or null. */
export function syncKeyOf(
  collection: SyncCollection,
  payload: SyncPayload | SyncCanonicalItem["payload"],
): string | null {
  const key = SYNC_COLLECTION_DEFINITIONS[collection].key as
    | ((payload: unknown) => string)
    | undefined;
  return key && payload ? key(payload) : null;
}

/** Why the server would refuse this payload, or null. */
export function syncPayloadError(
  collection: SyncCollection,
  payload: SyncPayload,
): string | null {
  const parsed =
    SYNC_COLLECTION_DEFINITIONS[collection].send.safeParse(payload);
  return parsed.success
    ? null
    : parsed.error.issues.map((issue) => issue.message).join("; ");
}

export interface SyncPushMutation {
  collection: SyncCollection;
  scopeType: SyncScopeType;
  scopeId: string;
  syncId: string;
  expectedSyncVersion: number | null;
  payload: SyncPayload | null;
}

export function pushRequestBytes(
  mutations: readonly SyncPushMutation[],
): number {
  return Buffer.byteLength(JSON.stringify({ mutations }), "utf8");
}

export interface LargeItemLimits {
  maxPayloadBytes: number;
  maxPushBatch: number;
  maxPullLimit: number;
}

/**
 * Limits of a collection with large items, or undefined for the others. The
 * server can advertise lower ones.
 */
export function largeItemLimits(
  collection: SyncCollection,
  advertised?: LargeItemLimits,
): LargeItemLimits | undefined {
  const { maxItemBytes } = SYNC_COLLECTION_DEFINITIONS[collection];
  if (maxItemBytes === undefined) return undefined;
  const limits = syncCollectionLimits(collection);
  return {
    maxPayloadBytes: Math.min(
      maxItemBytes,
      advertised?.maxPayloadBytes ?? maxItemBytes,
    ),
    maxPushBatch: Math.min(
      limits.maxPushBatch,
      advertised?.maxPushBatch ?? limits.maxPushBatch,
    ),
    maxPullLimit: Math.min(
      limits.maxPullLimit,
      advertised?.maxPullLimit ?? limits.maxPullLimit,
    ),
  };
}

// The contract's request schemas fix the current server limits. The server
// advertises its limits through bootstrap, so these schemas keep the shape
// rules without those numbers: a released app must accept a limit that the
// server raises later.
export const SettingsSyncPullCollectionRequestSchema =
  SyncPullCollectionRequestSchema.extend({
    limit: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  });

export const SettingsSyncPullRequestSchema = SyncPullQuerySchema.extend({
  collections: z
    .array(SettingsSyncPullCollectionRequestSchema)
    .min(1)
    .refine(
      (requests) =>
        new Set(requests.map((request) => request.collection)).size ===
        requests.length,
      "collection must be requested at most once",
    ),
}).refine(
  ({ scopeType, collections }) =>
    collections.every(({ collection }) =>
      collectionSupportsScope(collection, scopeType),
    ),
  "collection does not support this scope",
);

export const SettingsSyncPushRequestSchema = z
  .object({ mutations: z.array(SyncPushMutationSchema) })
  .strict();
