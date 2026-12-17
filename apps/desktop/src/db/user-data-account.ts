import { eq } from "drizzle-orm";
import { db } from ".";
import { appSettings } from "./schema";
import type { SyncDatabase } from "./settings-sync/types";

export function getUserDataAccountId(
  database: SyncDatabase = db,
): string | null {
  return (
    database.select().from(appSettings).where(eq(appSettings.id, 1)).get()?.data
      .auth?.userInfo?.sub ?? null
  );
}
