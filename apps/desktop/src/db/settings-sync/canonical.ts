import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";

import { SETTINGS_SYNC_COLLECTIONS } from "../../constants/sync-collections";
import { syncKeyOf } from "../../types/settings-sync";
import {
  syncItemState,
  syncOutbox,
  type SyncCollection,
  type SyncItemState,
  type SyncOutbox,
  type SyncPayload,
} from "../schema";
import { SYNC_ADAPTERS } from "./adapters";
import { itemWhere, outboxWhere, payloadsEqual } from "./query";
import type {
  CanonicalSyncItem,
  CapturedSyncHead,
  ReceivedPayload,
  SyncContext,
  SyncDatabase,
  SyncItemIdentity,
  SyncItemRef,
  SyncRejection,
} from "./types";

const NO_HEAD = {
  headPresent: false,
  headPayload: null,
  headExpectedSyncVersion: null,
  headSequence: null,
};

function findSidecar(
  database: SyncDatabase,
  identity: SyncItemIdentity,
): SyncItemState | undefined {
  return database.select().from(syncItemState).where(itemWhere(identity)).get();
}

export function findPending(
  database: SyncDatabase,
  identity: SyncItemIdentity,
): SyncOutbox | undefined {
  return database.select().from(syncOutbox).where(outboxWhere(identity)).get();
}

/** The waiting change that a captured head belongs to, if it still has that head. */
export function findPendingHead(
  database: SyncDatabase,
  head: CapturedSyncHead,
): SyncOutbox | undefined {
  const pending = findPending(database, head);
  return pending?.headPresent && pending.headSequence === head.headSequence
    ? pending
    : undefined;
}

/**
 * Whether the item syncs in the other one of two collections with the same items
 * (see `replaces`), so that a download must leave it alone. A change that waits in
 * the old collection goes to the server first.
 */
export function syncsElsewhere(
  database: SyncDatabase,
  fence: SyncContext,
  { collection, syncId }: SyncItemRef,
): boolean {
  const older = SYNC_ADAPTERS[collection].replaces;
  if (older)
    return !!findPending(database, { ...fence, collection: older, syncId });
  const newer = SETTINGS_SYNC_COLLECTIONS.find(
    (name) => SYNC_ADAPTERS[name].replaces === collection,
  );
  return (
    !!newer && !!findSidecar(database, { ...fence, collection: newer, syncId })
  );
}

/** What the next upload of a waiting change sends. A captured head stays the same. */
export function headOf(pending: SyncOutbox) {
  if (pending.headPresent)
    return {
      headPayload: pending.headPayload,
      headExpectedSyncVersion: pending.headExpectedSyncVersion,
      headSequence: pending.headSequence ?? pending.desiredSequence,
    };
  return {
    headPayload: pending.desiredPayload,
    headExpectedSyncVersion:
      pending.desiredParentHeadSequence === null
        ? pending.desiredBaseSyncVersion
        : pending.desiredParentSyncVersion,
    headSequence: pending.desiredSequence,
  };
}

export const hasNewerEdit = (pending: SyncOutbox): boolean =>
  pending.headPresent && pending.desiredSequence !== pending.headSequence;

function deletePending(
  database: SyncDatabase,
  identity: SyncItemIdentity,
): void {
  database.delete(syncOutbox).where(outboxWhere(identity)).run();
}

/**
 * Puts the server state of an item in its local table. If a waiting change has
 * its name, the item stays hidden: that change uploads later, and then the
 * server deletes this item.
 */
function writeLocal(
  database: SyncDatabase,
  fence: SyncContext,
  collection: SyncCollection,
  syncId: string,
  payload: ReceivedPayload<SyncCollection> | null,
): void {
  const adapter = SYNC_ADAPTERS[collection];
  const key = syncKeyOf(collection, payload);
  if (key !== null) {
    const owner = adapter.keyed!.findByKey(database, fence, key);
    if (owner !== null && owner !== syncId) {
      const isWaiting = findPending(database, {
        ...fence,
        collection,
        syncId: owner,
      });
      adapter.write(database, fence, isWaiting ? syncId : owner, null);
      if (isWaiting) return;
    }
  }
  adapter.write(database, fence, syncId, payload);
}

/**
 * Shows the items that `writeLocal` hid, when the waiting change lost or gave up
 * the name. Returns the items that it shows.
 */
export function showHiddenItems(
  database: SyncDatabase,
  fence: SyncContext,
  collection: SyncCollection,
): SyncItemRef[] {
  const { keyed, write } = SYNC_ADAPTERS[collection];
  if (!keyed) return [];
  const usedKeys = new Set(keyed.listKeys(database, fence));
  return (
    database
      .select({
        syncId: syncItemState.syncId,
        payload: syncItemState.acceptedPayload,
      })
      .from(syncItemState)
      .leftJoin(
        syncOutbox,
        outboxWhere({ ...fence, collection, syncId: syncItemState.syncId }),
      )
      .where(
        and(
          eq(syncItemState.scopeType, fence.scopeType),
          eq(syncItemState.scopeId, fence.scopeId),
          eq(syncItemState.collection, collection),
          isNotNull(syncItemState.acceptedPayload),
          isNull(syncOutbox.syncId),
        ),
      )
      // Until the next page arrives, two items can have one name. The newest one
      // has it on the server.
      .orderBy(desc(syncItemState.acceptedSyncVersion))
      .all()
      .flatMap(({ syncId, payload }) => {
        const key = syncKeyOf(collection, payload)!;
        if (usedKeys.has(key)) return [];
        usedKeys.add(key);
        write(database, fence, syncId, payload);
        return [{ collection, syncId }];
      })
  );
}

/** Shows the last known server state of an item. */
function restoreAccepted(
  database: SyncDatabase,
  fence: SyncContext,
  { collection, syncId }: SyncItemRef,
): void {
  const accepted = findSidecar(database, { ...fence, collection, syncId });
  writeLocal(
    database,
    fence,
    collection,
    syncId,
    accepted?.acceptedPayload ?? null,
  );
}

export function discardPendingScopeMutations(
  database: SyncDatabase,
  fence: SyncContext,
): void {
  const discarded = database
    .delete(syncOutbox)
    .where(
      and(
        eq(syncOutbox.scopeType, fence.scopeType),
        eq(syncOutbox.scopeId, fence.scopeId),
      ),
    )
    .returning()
    .all();
  for (const pending of discarded) restoreAccepted(database, fence, pending);
}

function setAcceptedState(
  database: SyncDatabase,
  identity: SyncItemIdentity,
  acceptedSyncVersion: number | null,
  acceptedPayload: ReceivedPayload<SyncCollection> | null,
): void {
  const { scopeType, scopeId, collection, syncId } = identity;
  const older = SYNC_ADAPTERS[collection].replaces;
  // From now on, the item does not sync in the older collection.
  if (older)
    database
      .delete(syncItemState)
      .where(itemWhere({ ...identity, collection: older }))
      .run();

  const accepted = { acceptedSyncVersion, acceptedPayload };
  database
    .insert(syncItemState)
    .values({ scopeType, scopeId, collection, syncId, ...accepted })
    .onConflictDoUpdate({
      target: [
        syncItemState.scopeType,
        syncItemState.scopeId,
        syncItemState.collection,
        syncItemState.syncId,
      ],
      set: accepted,
    })
    .run();
}

/** The server has the captured head of a change. A newer edit stays queued. */
export function acceptHead(
  database: SyncDatabase,
  fence: SyncContext,
  pending: SyncOutbox,
  syncVersion: number,
): void {
  const { collection, syncId, headPayload } = pending;
  const accepted = findSidecar(database, pending)?.acceptedSyncVersion ?? null;
  if (accepted !== null && accepted > syncVersion) return;
  // The local row of a document has the head already, with later edits.
  const isDocument = !!SYNC_ADAPTERS[collection].docIdOf;
  const payload = isDocument
    ? null
    : (headPayload as ReceivedPayload<SyncCollection> | null);
  setAcceptedState(database, pending, syncVersion, payload);

  if (!hasNewerEdit(pending)) {
    deletePending(database, pending);
    if (!isDocument) writeLocal(database, fence, collection, syncId, payload);
    return;
  }

  if (pending.desiredParentHeadSequence !== pending.headSequence) {
    throw new Error("Sync tail does not reference its satisfied head");
  }
  database
    .update(syncOutbox)
    .set({ desiredParentSyncVersion: syncVersion, ...NO_HEAD })
    .where(outboxWhere(pending))
    .run();
}

/** The server refuses a head for good. A newer edit of the item stays queued. */
export function rejectHead(
  database: SyncDatabase,
  fence: SyncContext,
  pending: SyncOutbox,
): void {
  if (SYNC_ADAPTERS[pending.collection].onReject || hasNewerEdit(pending)) {
    blockPending(database, fence, pending, { reason: "refused" });
  } else {
    deletePending(database, pending);
    restoreAccepted(database, fence, pending);
  }
}

/**
 * Stops the upload of a change until the next edit. An edit that is newer than
 * the rejected head uploads with its own base.
 */
export function blockPending(
  database: SyncDatabase,
  fence: SyncContext,
  pending: SyncOutbox,
  rejection: SyncRejection,
): void {
  const stops = !hasNewerEdit(pending);
  database
    .update(syncOutbox)
    .set({
      blockedReason: stops ? rejection.reason : null,
      desiredParentHeadSequence: null,
      desiredParentSyncVersion: null,
      ...NO_HEAD,
    })
    .where(outboxWhere(pending))
    .run();
  if (stops)
    SYNC_ADAPTERS[pending.collection].onReject?.(
      database,
      fence,
      pending.syncId,
      rejection,
    );
}

/**
 * Applies a document as the server has it. Returns true if this device took it.
 * A waiting edit of the same document stays: the reply to its upload has what
 * this device does not have. An edit of another document is dropped. `sent` is
 * what this device sent before the waiting change, if `item` is the reply to it.
 */
export function applyDocument(
  database: SyncDatabase,
  fence: SyncContext,
  { collection, syncId, syncVersion, payload }: CanonicalSyncItem,
  sent: SyncPayload | null = null,
): boolean {
  const identity = { ...fence, collection, syncId };
  const { docIdOf, write } = SYNC_ADAPTERS[collection];
  const pending = findPending(database, identity);
  // A delete always wins, here and on the server. A new document of this device
  // replaces the one that it sent before.
  const waits =
    pending &&
    payload &&
    (!pending.desiredPayload ||
      [pending.desiredPayload, sent].some(
        (own) => own && docIdOf!(own) === docIdOf!(payload),
      ));
  if (waits) return false;

  setAcceptedState(database, identity, syncVersion, null);
  deletePending(database, identity);
  write(database, fence, syncId, payload);
  return true;
}

/**
 * Applies an item as the server has it. Returns true if the item is now
 * different on this device. `rejected` means that the server refused the waiting
 * change because of this item.
 */
export function applyCanonicalItem(
  database: SyncDatabase,
  fence: SyncContext,
  item: CanonicalSyncItem,
  { rejected = false } = {},
): boolean {
  const { collection, syncId, syncVersion, payload } = item;
  const identity = { ...fence, collection, syncId };
  const sidecar = findSidecar(database, identity);
  const acceptedVersion = sidecar?.acceptedSyncVersion ?? null;

  // The answer to a refused change is the newest state, also with an older
  // version.
  if (acceptedVersion !== null && syncVersion < acceptedVersion && !rejected)
    return false;

  if (SYNC_ADAPTERS[collection].docIdOf) {
    if (syncVersion === acceptedVersion && !rejected) return false;
    return applyDocument(database, fence, item);
  }

  const pending = findPending(database, identity);
  // The waiting change is already based on this version.
  if (pending && syncVersion === acceptedVersion && !rejected) {
    setAcceptedState(database, identity, syncVersion, payload);
    return false;
  }

  // The server has the captured head, but the reply to the upload was lost.
  if (
    pending &&
    hasNewerEdit(pending) &&
    payloadsEqual(pending.headPayload, payload) &&
    !payloadsEqual(pending.desiredPayload, payload)
  ) {
    acceptHead(database, fence, pending, syncVersion);
    return false;
  }

  const before = pending
    ? pending.desiredPayload
    : (sidecar?.acceptedPayload ?? null);
  const changed = !payloadsEqual(before, payload);

  setAcceptedState(database, identity, syncVersion, payload);
  deletePending(database, identity);
  writeLocal(database, fence, collection, syncId, payload);
  // Echoes and acknowledged local heads are no change. Only a remote change
  // advances the editor marker, independently of the accepted version.
  if (changed)
    database
      .update(syncItemState)
      .set({ noteRemoteVersion: syncVersion })
      .where(itemWhere(identity))
      .run();
  if (changed && pending)
    SYNC_ADAPTERS[collection].onLost?.(database, fence, {
      syncId,
      lost: pending.desiredPayload,
      server: { syncVersion, payload },
    });
  return changed;
}

/** The server refused a change because it does not have the item. */
export function applyCanonicalAbsence(
  database: SyncDatabase,
  fence: SyncContext,
  pending: SyncOutbox,
): void {
  const { collection, syncId, desiredPayload: lost } = pending;
  setAcceptedState(database, pending, null, null);
  deletePending(database, pending);
  writeLocal(database, fence, collection, syncId, null);
  SYNC_ADAPTERS[collection].onLost?.(database, fence, {
    syncId,
    lost,
    server: null,
  });
}
