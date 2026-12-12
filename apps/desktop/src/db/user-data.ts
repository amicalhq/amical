import { and, eq, isNotNull, isNull, ne, or } from "drizzle-orm";
import { db } from ".";
import {
  activityMaterializationState,
  activityOutbox,
  appSettings,
  dailyStatsBackup,
  dictationStats,
  notes,
  noteViews,
  snippets,
  syncClientState,
  syncCollectionState,
  syncItemState,
  syncOutbox,
  syncScopeState,
  transcriptions,
  vocabulary,
} from "./schema";
import { deleteCloudNoteRecordings } from "./note-recordings";
import { deleteAllNoteViews } from "./note-views";
import { hasUnsyncedRows } from "./settings-sync/outbox";
import { getUserDataAccountId } from "./user-data-account";

export function hasPendingUserData(): boolean {
  if (
    db.select({ id: syncOutbox.syncId }).from(syncOutbox).limit(1).get() ||
    db
      .select({ id: activityOutbox.activityId })
      .from(activityOutbox)
      .limit(1)
      .get() ||
    db
      .select({ id: transcriptions.id })
      .from(transcriptions)
      .where(
        or(
          and(
            eq(transcriptions.disposition, "success"),
            eq(transcriptions.activityPending, true),
          ),
          // A failed commit/repair can leave recoverable audio in custody.
          and(
            isNotNull(transcriptions.sessionId),
            isNull(transcriptions.disposition),
          ),
        ),
      )
      .limit(1)
      .get() ||
    db
      .select({ id: notes.id })
      .from(notes)
      .where(
        or(ne(notes.contentFormat, "markdown-v1"), isNull(notes.accountId)),
      )
      .limit(1)
      .get() ||
    // A summary is not uploaded yet: it exists on this device only.
    db.select({ id: noteViews.id }).from(noteViews).limit(1).get()
  )
    return true;

  // Rows from before the sign-in count too, also when they are not in the queue yet.
  return hasUnsyncedRows(getUserDataAccountId() ?? "");
}

// Local deletion only: never enqueue cloud tombstones or reset device settings.
export function clearUserData() {
  return db.transaction((tx) => {
    const audio = tx
      .select({ id: transcriptions.id, audioFile: transcriptions.audioFile })
      .from(transcriptions)
      .all();
    tx.delete(transcriptions).run();
    tx.delete(dictationStats).run();
    tx.delete(dailyStatsBackup).run();
    tx.delete(vocabulary).run();
    tx.delete(snippets).run();
    tx.delete(notes).run();
    deleteCloudNoteRecordings(tx);
    deleteAllNoteViews(tx);
    tx.delete(syncOutbox).run();
    tx.delete(syncItemState).run();
    tx.delete(syncCollectionState).run();
    tx.delete(syncScopeState).run();
    tx.delete(syncClientState).run();
    tx.delete(activityOutbox).run();
    tx.delete(activityMaterializationState).run();
    return audio;
  });
}
