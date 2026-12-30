import { eq, isNull, or } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { db } from ".";
import { appSettings, notes } from "./schema";
import { activeUserIdentity } from "./settings-sync/active-state";
import type { SyncDatabase } from "./settings-sync/types";

export function getUserDataAccountId(
  database: SyncDatabase = db,
): string | null {
  return (
    database.select().from(appSettings).where(eq(appSettings.id, 1)).get()?.data
      .auth?.userInfo?.sub ?? null
  );
}

/** The user that a new note (and its recordings) gets; null = none. */
export function noteOwnerUserId(): string | null {
  return activeUserIdentity()?.scopeId ?? getUserDataAccountId();
}

/** Rows with no owner, and rows of the user that is signed in. */
export function visibleOwnerWhere(userColumn: AnySQLiteColumn) {
  const userId = noteOwnerUserId();
  return userId
    ? or(isNull(userColumn), eq(userColumn, userId))!
    : isNull(userColumn);
}

export const visibleNotesWhere = () => visibleOwnerWhere(notes.userId);
