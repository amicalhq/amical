import { isDeepStrictEqual } from "node:util";
import {
  and,
  eq,
  isNotNull,
  isNull,
  ne,
  sql,
  type AnyColumn,
} from "drizzle-orm";

import {
  syncCollectionState,
  syncItemState,
  syncOutbox,
  type SyncCollection,
  type SyncScopeType,
} from "../schema";
import type { SyncContext, SyncDatabase, SyncItemIdentity } from "./types";

export const collectionWhere = (
  context: Pick<SyncContext, "scopeType" | "scopeId">,
  collection: SyncCollection,
) =>
  and(
    eq(syncCollectionState.scopeType, context.scopeType),
    eq(syncCollectionState.scopeId, context.scopeId),
    eq(syncCollectionState.collection, collection),
  );

export const itemWhere = (identity: {
  scopeType: SyncScopeType;
  scopeId: string;
  collection: SyncCollection | AnyColumn;
  syncId: string | AnyColumn;
}) =>
  and(
    eq(syncItemState.scopeType, identity.scopeType),
    eq(syncItemState.scopeId, identity.scopeId),
    eq(syncItemState.collection, identity.collection),
    eq(syncItemState.syncId, identity.syncId),
  );

export const outboxWhere = (identity: {
  scopeType: SyncScopeType;
  scopeId: string;
  collection: SyncCollection | AnyColumn;
  syncId: string | AnyColumn;
}) =>
  and(
    eq(syncOutbox.scopeType, identity.scopeType),
    eq(syncOutbox.scopeId, identity.scopeId),
    eq(syncOutbox.collection, identity.collection),
    eq(syncOutbox.syncId, identity.syncId),
  );

/** The kind of the change of an item that waits for the upload. */
export function waitingChange(
  database: SyncDatabase,
  identity: SyncItemIdentity,
): "edit" | "delete" | null {
  // Does not read the payload, which can be long.
  const pending = database
    .select({ isDelete: sql<number>`${syncOutbox.desiredPayload} is null` })
    .from(syncOutbox)
    .where(outboxWhere(identity))
    .get();
  if (!pending) return null;
  return pending.isDelete ? "delete" : "edit";
}

/** The version of the last state of the item that the server sent. */
export const acceptedSyncVersion = (
  database: SyncDatabase,
  identity: SyncItemIdentity,
): number | null =>
  database
    .select({ version: syncItemState.acceptedSyncVersion })
    .from(syncItemState)
    .where(itemWhere(identity))
    .get()?.version ?? null;

/** The last state that the server sent of the item is a delete. */
export const isDeletedOnServer = (
  database: SyncDatabase,
  identity: SyncItemIdentity,
): boolean =>
  !!database
    .select({ syncId: syncItemState.syncId })
    .from(syncItemState)
    .where(
      and(
        itemWhere(identity),
        isNotNull(syncItemState.acceptedSyncVersion),
        isNull(syncItemState.acceptedPayload),
      ),
    )
    .get();

/** The item is deleted on the server, or its delete waits for the upload. */
export function isDeletedInSync(
  database: SyncDatabase,
  identity: SyncItemIdentity,
): boolean {
  const waiting = waitingChange(database, identity);
  return waiting ? waiting === "delete" : isDeletedOnServer(database, identity);
}

/** Rows of all organizations except one. */
export const otherOrganizationsWhere = (
  table: { scopeType: AnyColumn; scopeId: AnyColumn },
  keepScopeId: string | null,
) => and(eq(table.scopeType, "org"), ne(table.scopeId, keepScopeId ?? ""));

export const payloadsEqual = (left: unknown, right: unknown): boolean =>
  isDeepStrictEqual(left, right);
