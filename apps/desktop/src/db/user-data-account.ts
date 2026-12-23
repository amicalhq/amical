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

/** The account that a new note (and its recordings) gets; null = none. */
export function noteOwnerAccountId(): string | null {
  return activeUserIdentity()?.scopeId ?? getUserDataAccountId();
}

/** Rows with no owner, and rows of the account that is signed in. */
export function visibleOwnerWhere(accountColumn: AnySQLiteColumn) {
  const accountId = noteOwnerAccountId();
  return accountId
    ? or(isNull(accountColumn), eq(accountColumn, accountId))!
    : isNull(accountColumn);
}

export const visibleNotesWhere = () => visibleOwnerWhere(notes.accountId);
