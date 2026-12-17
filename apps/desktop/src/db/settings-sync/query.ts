import { isDeepStrictEqual } from "node:util";
import { and, eq, ne, type AnyColumn } from "drizzle-orm";

import {
  syncCollectionState,
  syncItemState,
  syncOutbox,
  type SyncCollection,
  type SyncScopeType,
} from "../schema";
import type { SyncContext } from "./types";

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

/** Rows of all organizations except one. */
export const otherOrganizationsWhere = (
  table: { scopeType: AnyColumn; scopeId: AnyColumn },
  keepScopeId: string | null,
) => and(eq(table.scopeType, "org"), ne(table.scopeId, keepScopeId ?? ""));

export const payloadsEqual = (left: unknown, right: unknown): boolean =>
  isDeepStrictEqual(left, right);
