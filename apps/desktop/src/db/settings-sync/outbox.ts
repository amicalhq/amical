import { and, eq, gt, inArray, isNull } from "drizzle-orm";

import { db } from "..";
import { SETTINGS_SYNC_COLLECTIONS } from "../../constants/sync-collections";
import {
  collectionSupportsScope,
  pushRequestBytes,
  syncPayloadError,
  type LargeItemLimits,
  type SyncPushMutation,
} from "../../types/settings-sync";
import {
  syncOutbox,
  type SyncCollection,
  type SyncOutbox,
  type SyncPayload,
  type SyncScopeType,
} from "../schema";
import { getUserDataAccountId } from "../user-data-account";
import {
  activeUserIdentity,
  activeWritableOrganizationIdentity,
  contextIsActive,
  notifyLocalSyncMutation,
} from "./active-state";
import { SYNC_ADAPTERS } from "./adapters";
import {
  acceptHead,
  applyCanonicalAbsence,
  applyCanonicalItem,
  blockPending,
  findPendingHead,
  findSidecar,
  hasNewerEdit,
  headOf,
  rejectHead,
  setAcceptedState,
} from "./canonical";
import { enqueueLocalMutation } from "./mutations";
import { outboxWhere } from "./query";
import type {
  CapturedSyncHead,
  LocalSyncMutation,
  PushSyncResult,
  SyncContext,
  SyncDatabase,
  SyncItemRef,
  SyncRejection,
} from "./types";

export function recordLocalSyncMutation(
  database: SyncDatabase,
  collection: SyncCollection,
  syncId: string,
  payload: SyncPayload | null,
): void {
  const accountId =
    activeUserIdentity()?.scopeId ?? getUserDataAccountId(database);
  if (!accountId) return;
  const identity = { scopeType: "user" as const, scopeId: accountId };
  enqueueLocalMutation(database, identity, collection, syncId, payload);
}

export function recordOrganizationSyncMutation(
  database: SyncDatabase,
  collection: SyncCollection,
  syncId: string,
  payload: SyncPayload | null,
): void {
  if (!collectionSupportsScope(collection, "org"))
    throw new Error("This collection does not support organization scope");
  const identity = activeWritableOrganizationIdentity();
  if (!identity) {
    throw new Error("Organization language assets are read-only");
  }
  enqueueLocalMutation(database, identity, collection, syncId, payload);
}

export function getWritableOrganizationIdentity(): {
  scopeType: "org";
  scopeId: string;
} | null {
  return activeWritableOrganizationIdentity();
}

function enqueueLocalSyncMutationsBulk(
  database: SyncDatabase,
  identity: { scopeType: SyncScopeType; scopeId: string },
  mutations: LocalSyncMutation[],
): void {
  if (mutations.length === 0) return;

  for (const mutation of mutations) {
    enqueueLocalMutation(
      database,
      identity,
      mutation.collection,
      mutation.syncId,
      mutation.payload,
      { notify: false },
    );
  }

  notifyLocalSyncMutation();
}

export function recordLocalSyncMutations(
  database: SyncDatabase,
  mutations: LocalSyncMutation[],
): void {
  const accountId =
    activeUserIdentity()?.scopeId ?? getUserDataAccountId(database);
  if (!accountId) return;
  const identity = { scopeType: "user" as const, scopeId: accountId };
  enqueueLocalSyncMutationsBulk(database, identity, mutations);
}

/** Queues the rows of this account that were never in the upload queue. */
export async function adoptVisibleRows(
  fence: SyncContext,
  database: typeof db = db,
): Promise<boolean> {
  return database.transaction((tx) => {
    if (!contextIsActive(fence)) return false;
    if (fence.scopeType !== "user") return false;

    const identity = { scopeType: "user" as const, scopeId: fence.scopeId };
    const rows = SETTINGS_SYNC_COLLECTIONS.flatMap((collection) => {
      const adapter = SYNC_ADAPTERS[collection];
      adapter.claimRows?.(tx, fence.accountId);
      return adapter
        .listUnsynced(tx, fence.accountId)
        .map((row) => ({ collection, ...row }));
    });
    enqueueLocalSyncMutationsBulk(tx, identity, rows);
    return true;
  });
}

export function hasUnsyncedRows(
  accountId: string,
  collections: readonly SyncCollection[] = SETTINGS_SYNC_COLLECTIONS,
  database: SyncDatabase = db,
): boolean {
  return collections.some(
    (collection) =>
      SYNC_ADAPTERS[collection].listUnsynced(database, accountId).length > 0,
  );
}

export async function resetNoteUploadDelays(): Promise<boolean> {
  const result = db
    .update(syncOutbox)
    .set({ desiredNotBefore: 0 })
    .where(
      and(
        eq(syncOutbox.collection, "note"),
        gt(syncOutbox.desiredNotBefore, 0),
        isNull(syncOutbox.blockedReason),
      ),
    )
    .run();
  return result.changes > 0;
}

// During this run, unrelated sync wakes must still respect note edit deadlines.
export function getNextNotePushAt(): number | null {
  const identity = activeUserIdentity();
  if (!identity) return null;
  return (
    db
      .select({ deadline: syncOutbox.desiredNotBefore })
      .from(syncOutbox)
      .where(
        and(
          eq(syncOutbox.scopeType, "user"),
          eq(syncOutbox.scopeId, identity.scopeId),
          eq(syncOutbox.collection, "note"),
          eq(syncOutbox.headPresent, false),
          isNull(syncOutbox.blockedReason),
          gt(syncOutbox.desiredNotBefore, Date.now()),
        ),
      )
      .orderBy(syncOutbox.desiredNotBefore)
      .limit(1)
      .get()?.deadline ?? null
  );
}

export interface SyncPushLimits {
  maxPushBytes: number;
  itemLimits?: Partial<Record<SyncCollection, LargeItemLimits>>;
}

const captureHead = (
  fence: SyncContext,
  pending: SyncOutbox,
): CapturedSyncHead => ({
  ...fence,
  collection: pending.collection,
  syncId: pending.syncId,
  ...headOf(pending),
});

export const toPushMutation = (head: CapturedSyncHead): SyncPushMutation => ({
  collection: head.collection,
  scopeType: head.scopeType,
  scopeId: head.scopeId,
  syncId: head.syncId,
  expectedSyncVersion: head.headExpectedSyncVersion,
  payload: head.headPayload,
});

/** Why this change cannot be uploaded, for collections that keep such changes. */
function findRejection(
  fence: SyncContext,
  pending: SyncOutbox,
  limits: SyncPushLimits,
): SyncRejection | null {
  const { collection } = pending;
  if (!SYNC_ADAPTERS[collection].onReject) return null;
  const mutation = toPushMutation(captureHead(fence, pending));
  if (mutation.payload !== null) {
    const message = syncPayloadError(collection, mutation.payload);
    if (message !== null) return { reason: "invalid", message };
    const maxBytes = limits.itemLimits?.[collection]?.maxPayloadBytes;
    const bytes = Buffer.byteLength(JSON.stringify(mutation.payload), "utf8");
    if (maxBytes !== undefined && bytes > maxBytes)
      return { reason: "too_large" };
  }
  return pushRequestBytes([mutation]) > limits.maxPushBytes
    ? { reason: "too_large" }
    : null;
}

/**
 * Freezes the waiting changes that can be uploaded now. `changed` has the items
 * that cannot be uploaded and show that on the device.
 */
export async function capturePushHeads(
  fence: SyncContext,
  database: typeof db = db,
  collections: readonly SyncCollection[] = SETTINGS_SYNC_COLLECTIONS,
  limits: SyncPushLimits = { maxPushBytes: Infinity },
): Promise<{ heads: CapturedSyncHead[]; changed: SyncItemRef[] }> {
  if (collections.length === 0) return { heads: [], changed: [] };
  return database.transaction((tx) => {
    if (!contextIsActive(fence)) return { heads: [], changed: [] };

    const changed: SyncItemRef[] = [];
    const waiting = tx
      .select()
      .from(syncOutbox)
      .where(
        and(
          eq(syncOutbox.scopeType, fence.scopeType),
          eq(syncOutbox.scopeId, fence.scopeId),
          inArray(syncOutbox.collection, [...collections]),
          isNull(syncOutbox.blockedReason),
        ),
      )
      .all()
      .filter((pending) => {
        if (!pending.headPresent && pending.desiredNotBefore > Date.now())
          return false;
        const rejection = findRejection(fence, pending, limits);
        if (!rejection) return true;
        blockPending(tx, fence, pending, rejection);
        changed.push(pending);
        return false;
      });

    // Changes after the newer edit of an uploading item wait for that edit.
    const firstNewerEdit = Math.min(
      ...waiting.flatMap((pending) =>
        hasNewerEdit(pending) ? [pending.desiredSequence] : [],
      ),
    );
    const ready = waiting
      .filter((pending) => headOf(pending).headSequence < firstNewerEdit)
      .sort(
        (left, right) => headOf(left).headSequence - headOf(right).headSequence,
      );

    const heads = ready.map((pending) => {
      if (!pending.headPresent)
        tx.update(syncOutbox)
          .set({ headPresent: true, ...headOf(pending) })
          .where(outboxWhere(pending))
          .run();
      return captureHead(fence, pending);
    });
    return { heads, changed };
  });
}

/** Returns the items that changed on this device, or null for an old session. */
export async function applyPushResults(
  fence: SyncContext,
  heads: CapturedSyncHead[],
  results: PushSyncResult[],
  database: typeof db = db,
): Promise<SyncItemRef[] | null> {
  return database.transaction((tx) => {
    if (!contextIsActive(fence)) return null;

    const changed: SyncItemRef[] = [];
    for (const [index, result] of results.entries()) {
      const head = heads[index];
      if (!head || result.syncId !== head.syncId) {
        throw new Error("Push result does not match captured head");
      }
      const pending = findPendingHead(tx, head);
      if (!pending) continue;

      if (result.status === "ok") {
        acceptHead(tx, fence, pending, result.syncVersion);
        continue;
      }
      if (result.status === "error") {
        if (result.reason === "unauthorized_scope") continue;
        rejectHead(tx, fence, pending);
        changed.push(head);
        continue;
      }
      if (result.reason === "version_conflict") {
        if (result.canonical) {
          applyCanonicalItem(tx, fence, result.canonical, { rejected: true });
        } else {
          applyCanonicalAbsence(tx, fence, pending);
        }
        changed.push(head);
        continue;
      }

      const accepted = findSidecar(tx, head)?.acceptedSyncVersion ?? 0;
      if (!result.canonical) {
        setAcceptedState(tx, head, null, null);
      } else if (result.canonical.syncVersion >= accepted) {
        const { syncVersion, payload } = result.canonical;
        setAcceptedState(tx, head, syncVersion, payload);
      }
      rejectHead(tx, fence, pending);
      changed.push(head);
      if (result.conflictingItem) {
        applyCanonicalItem(tx, fence, result.conflictingItem, {
          preservePending: true,
        });
      }
    }
    return changed;
  });
}

export async function hasPendingSyncWork(
  fence: SyncContext,
  database: SyncDatabase = db,
  collections: readonly SyncCollection[] = SETTINGS_SYNC_COLLECTIONS,
): Promise<boolean> {
  if (collections.length === 0) return false;
  if (!contextIsActive(fence)) return false;
  const pending = database
    .select({ syncId: syncOutbox.syncId })
    .from(syncOutbox)
    .where(
      and(
        eq(syncOutbox.scopeType, fence.scopeType),
        eq(syncOutbox.scopeId, fence.scopeId),
        inArray(syncOutbox.collection, [...collections]),
        isNull(syncOutbox.blockedReason),
      ),
    )
    .limit(1)
    .get();
  return Boolean(pending);
}
