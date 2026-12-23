import { and, eq, inArray } from "drizzle-orm";

import { db } from "..";
import { syncCollectionState, type SyncCollection } from "../schema";
import { contextIsActive } from "./active-state";
import { SYNC_ADAPTERS } from "./adapters";
import {
  applyCanonicalItem,
  showHiddenItems,
  syncsElsewhere,
} from "./canonical";
import { collectionWhere } from "./query";
import { SETTINGS_SYNC_COLLECTIONS } from "../../constants/sync-collections";
import { collectionSupportsScope } from "../../types/settings-sync";
import type {
  PullCollectionCursor,
  PullCollectionPage,
  SyncContext,
  SyncDatabase,
  SyncItemRef,
} from "./types";

/** Returns the items that changed on this device, or null for an old session. */
export async function applyPullPages(
  fence: SyncContext,
  pages: PullCollectionPage[],
  database: typeof db = db,
): Promise<SyncItemRef[] | null> {
  return database.transaction((tx) => {
    if (!contextIsActive(fence)) return null;

    const changed: SyncItemRef[] = [];
    for (const page of pages) {
      for (const item of page.items) {
        if (syncsElsewhere(tx, fence, item)) continue;
        if (applyCanonicalItem(tx, fence, item)) changed.push(item);
      }
      changed.push(...showHiddenItems(tx, fence, page.collection));
      tx.update(syncCollectionState)
        .set({ cursor: page.cursor })
        .where(collectionWhere(fence, page.collection))
        .run();
    }
    return changed;
  });
}

export async function getPullCursors(
  fence: SyncContext,
  collections: readonly SyncCollection[] = SETTINGS_SYNC_COLLECTIONS,
  database: SyncDatabase = db,
): Promise<PullCollectionCursor[] | null> {
  // A new collection also brings the items that sync in the one it replaces.
  const replaced = collections.map((name) => SYNC_ADAPTERS[name].replaces);
  collections = collections.filter(
    (collection) =>
      collectionSupportsScope(collection, fence.scopeType) &&
      !replaced.includes(collection),
  );
  if (!contextIsActive(fence)) return null;
  if (collections.length === 0) return [];

  const rows = database
    .select({
      collection: syncCollectionState.collection,
      cursor: syncCollectionState.cursor,
    })
    .from(syncCollectionState)
    .where(
      and(
        eq(syncCollectionState.scopeType, fence.scopeType),
        eq(syncCollectionState.scopeId, fence.scopeId),
        inArray(syncCollectionState.collection, [...collections]),
      ),
    )
    .all();
  const cursorByCollection = new Map(
    rows.map((row) => [row.collection, row.cursor]),
  );
  if (collections.some((collection) => !cursorByCollection.has(collection))) {
    return null;
  }
  return collections.map((collection) => ({
    collection,
    cursor: cursorByCollection.get(collection)!,
  }));
}
