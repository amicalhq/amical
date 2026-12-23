import type {
  SYNC_COLLECTION_DEFINITIONS,
  SyncCanonicalItem,
  SyncPushResult,
} from "@amical/api-contracts/apps/v1";
import type { z } from "zod";
import type { db } from "..";
import type { SyncCollection, SyncPayload, SyncScopeType } from "../schema";

// The contract can have more collections than this app.
export type CanonicalSyncItem = Extract<
  SyncCanonicalItem,
  { collection: SyncCollection }
>;
type PushOk = Extract<SyncPushResult, { status: "ok" }>;
type PushConflict = Extract<SyncPushResult, { status: "conflict" }>;
export type PushSyncResult =
  | Exclude<SyncPushResult, PushOk | PushConflict>
  | (Omit<PushOk, "canonical"> & { canonical?: CanonicalSyncItem })
  | (Omit<PushConflict, "canonical" | "conflictingItem"> & {
      canonical: CanonicalSyncItem | null;
    });

export type SyncDatabase = Pick<
  typeof db,
  "select" | "insert" | "update" | "delete"
>;

export interface SyncContext {
  accountId: string;
  scopeType: SyncScopeType;
  scopeId: string;
}

export interface SyncItemIdentity {
  scopeType: SyncScopeType;
  scopeId: string;
  collection: SyncCollection;
  syncId: string;
}

/** An item that is now different on this device. */
export type SyncItemRef = Pick<SyncItemIdentity, "collection" | "syncId">;

export interface CapturedSyncHead extends SyncContext {
  collection: SyncCollection;
  syncId: string;
  headPayload: SyncPayload | null;
  headExpectedSyncVersion: number | null;
  headSequence: number;
  /** Must be in the same push as the head before it. */
  withPrevious?: boolean;
}

export interface AdvertisedSyncScope {
  scopeType: SyncScopeType;
  scopeId: string;
  role: string | null;
  canWrite: boolean;
  latestSyncVersion: number;
}

export interface ReconciledSyncScopes {
  contexts: SyncContext[];
  organizationChanged: boolean;
  capabilityChanged: boolean;
}

export interface LocalSyncMutation {
  collection: SyncCollection;
  syncId: string;
  payload: SyncPayload;
}

/** Why a change cannot be uploaded. */
export type SyncRejection =
  | { reason: "refused" | "too_large" }
  | { reason: "invalid"; message: string };

/** What this app uploads. */
export type SentPayload<Collection extends SyncCollection> = z.output<
  (typeof SYNC_COLLECTION_DEFINITIONS)[Collection]["send"]
>;
/** What the server returns. It can have values that this app cannot upload. */
export type ReceivedPayload<Collection extends SyncCollection> = NonNullable<
  Extract<CanonicalSyncItem, { collection: Collection }>["payload"]
>;

/**
 * How the sync engine reads and writes the local table of one collection. Each
 * call runs in a transaction of the engine. Limits, scopes, names and id forms
 * are not here: they come from the contract definition of the collection.
 */
export interface SyncCollectionAdapter<
  Collection extends SyncCollection = SyncCollection,
> {
  /** Saves the server state of an item. Null deletes the local row. */
  write(
    database: SyncDatabase,
    fence: SyncContext,
    syncId: string,
    payload: ReceivedPayload<Collection> | null,
  ): void;

  /** Rows that this account can have and that were never in the upload queue. */
  listUnsynced(
    database: SyncDatabase,
    accountId: string,
  ): { syncId: string; payload: SentPayload<Collection> }[];

  /**
   * Needed for a collection of Yjs documents. Returns the id of the document. The
   * server merges the edits of one document, and never two documents.
   */
  docIdOf?(
    payload: SentPayload<Collection> | ReceivedPayload<Collection>,
  ): string;

  /**
   * An older collection with the same items. An item syncs there until the app has
   * it in this one, and never goes back.
   */
  replaces?: SyncCollection;

  /** Gives rows from before the sign-in to this account. */
  claimRows?(database: SyncDatabase, accountId: string): void;

  /** Needed with a `key` in the definition. The key is the name of an item. */
  keyed?: {
    findByKey(
      database: SyncDatabase,
      fence: SyncContext,
      key: string,
    ): string | null;
    listKeys(database: SyncDatabase, fence: SyncContext): string[];
  };

  /** Needed with org scope: deletes the rows of all organizations except one. */
  clearOrganizations?(database: SyncDatabase, keepScopeId: string | null): void;

  /**
   * A waiting change lost to the server. Runs after the server state is saved, so
   * it can keep the lost change as another item, or queue it again for the same
   * item. A null payload is a delete. `server` is null if the server does not have
   * the item.
   */
  onLost?(
    database: SyncDatabase,
    fence: SyncContext,
    change: {
      syncId: string;
      lost: SentPayload<Collection> | null;
      server: {
        syncVersion: number;
        payload: ReceivedPayload<Collection> | null;
      } | null;
    },
  ): void;

  /**
   * With this, the engine checks a change before the upload, and one that the
   * server does not accept stays on the device until the next edit. Without it,
   * the item goes back to the server state.
   */
  onReject?(
    database: SyncDatabase,
    fence: SyncContext,
    syncId: string,
    rejection: SyncRejection,
  ): void;
}

export interface PullCollectionPage {
  collection: SyncCollection;
  items: CanonicalSyncItem[];
  cursor: number;
}

export interface PullCollectionCursor {
  collection: SyncCollection;
  cursor: number;
}
