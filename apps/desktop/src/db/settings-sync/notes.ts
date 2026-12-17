import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { noteDisplayTitle } from "../../notes/title";
import { syncPayloadError } from "../../types/settings-sync";
import {
  adoptNoteRecordings,
  deleteServerRecordingsOfNote,
} from "../note-recordings";
import { adoptNoteViews, deleteViewsOfNote } from "../note-views";
import {
  notes,
  syncItemState,
  type Note,
  type NoteSyncPayload,
} from "../schema";
import { activeUserIdentity } from "./active-state";
import { getUserDataAccountId } from "../user-data-account";
import { enqueueLocalMutation } from "./mutations";
import { itemWhere } from "./query";
import type { SyncCollectionAdapter, SyncContext, SyncDatabase } from "./types";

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

export function visibleNotesWhere() {
  return visibleOwnerWhere(notes.accountId);
}

export function findNoteSyncState(database: SyncDatabase, note: Note) {
  if (!note.accountId) return null;
  return (
    database
      .select({ remoteVersion: syncItemState.noteRemoteVersion })
      .from(syncItemState)
      .where(
        itemWhere({
          scopeType: "user",
          scopeId: note.accountId,
          collection: "note",
          syncId: note.id,
        }),
      )
      .get() ?? null
  );
}

export function noteSyncPayload(note: Note): NoteSyncPayload {
  return {
    schemaVersion: 1,
    title: note.title,
    icon: note.icon,
    body: { format: "markdown", content: note.content ?? "" },
    createdAtMs: note.createdAt.getTime(),
    updatedAtMs: note.updatedAt.getTime(),
  };
}

export function recordNoteMutation(
  database: SyncDatabase,
  note: Note,
  deleted = false,
) {
  if (!note.accountId) return;
  if (note.contentFormat !== "markdown-v1" && !deleted) return;
  const payload = deleted ? null : noteSyncPayload(note);
  enqueueLocalMutation(
    database,
    { scopeType: "user", scopeId: note.accountId },
    "note",
    note.id,
    payload,
  );
  // An explicit local deletion must never recover an older editor draft.
  if (deleted)
    database
      .update(syncItemState)
      .set({ noteRemoteVersion: null })
      .where(
        itemWhere({
          scopeType: "user",
          scopeId: note.accountId,
          collection: "note",
          syncId: note.id,
        }),
      )
      .run();
  if (payload)
    database
      .update(notes)
      .set({ syncError: syncPayloadError("note", payload) })
      .where(eq(notes.id, note.id))
      .run();
}

// Called in the transaction that replaces a divergent draft. Replays cannot
// make another copy after that transaction removes the pending edit.
export function preserveNoteConflict(
  database: SyncDatabase,
  fence: SyncContext,
  payload: NoteSyncPayload,
) {
  if (fence.scopeType !== "user")
    throw new Error("Notes only support user scope");
  const title = noteDisplayTitle({
    title: payload.title,
    content: payload.body.content,
  });
  const copy = database
    .insert(notes)
    .values({
      accountId: fence.scopeId,
      title: `${title} (conflict copy)`,
      icon: payload.icon,
      content: payload.body.content,
      contentFormat: "markdown-v1",
      createdAt: new Date(payload.createdAtMs),
      updatedAt: new Date(payload.updatedAtMs),
    })
    .returning()
    .get();
  recordNoteMutation(database, copy);
  return copy;
}

const REJECTION_MESSAGES = {
  refused:
    "Cloud sync rejected this note. Your changes are saved on this device.",
  too_large:
    "Note exceeds the server sync size limit. Your changes are saved on this device.",
};

const isNote = (accountId: string, syncId: string) =>
  and(eq(notes.accountId, accountId), eq(notes.id, syncId));

export const noteAdapter: SyncCollectionAdapter<"note"> = {
  write(database, fence, syncId, payload) {
    const where = isNote(fence.scopeId, syncId);
    if (payload === null) {
      database.delete(notes).where(where).run();
      deleteViewsOfNote(database, syncId);
      deleteServerRecordingsOfNote(database, syncId);
      return;
    }
    const values = {
      title: payload.title,
      icon: payload.icon,
      content: payload.body.content,
      contentFormat: "markdown-v1",
      createdAt: new Date(payload.createdAtMs),
      updatedAt: new Date(payload.updatedAtMs),
      syncError: null,
    };
    const updated = database
      .update(notes)
      .set(values)
      .where(where)
      .returning({ id: notes.id })
      .get();
    if (!updated)
      database
        .insert(notes)
        .values({ ...values, accountId: fence.scopeId, id: syncId })
        .run();
  },

  claimRows(database, accountId) {
    database
      .update(notes)
      .set({ accountId })
      .where(isNull(notes.accountId))
      .run();
    adoptNoteRecordings(database, accountId);
    adoptNoteViews(database, accountId);
  },

  listUnsynced(database, accountId) {
    // Finds the ids in the index first. The account and the format are stored
    // after the text, so a filter on them reads the text of every note.
    const unsyncedIds = database
      .select({ id: notes.id })
      .from(notes)
      .except(
        database
          .select({ id: syncItemState.syncId })
          .from(syncItemState)
          .where(
            and(
              eq(syncItemState.scopeType, "user"),
              eq(syncItemState.scopeId, accountId),
              eq(syncItemState.collection, "note"),
            ),
          ),
      );
    return database
      .select()
      .from(notes)
      .where(
        and(
          inArray(notes.id, unsyncedIds),
          or(isNull(notes.accountId), eq(notes.accountId, accountId)),
          eq(notes.contentFormat, "markdown-v1"),
        ),
      )
      .all()
      .map((note) => ({ syncId: note.id, payload: noteSyncPayload(note) }));
  },

  onLost(database, fence, { lost }) {
    if (lost) preserveNoteConflict(database, fence, lost);
  },

  onReject(database, fence, syncId, rejection) {
    database
      .update(notes)
      .set({
        syncError:
          rejection.reason === "invalid"
            ? rejection.message
            : REJECTION_MESSAGES[rejection.reason],
      })
      .where(isNote(fence.scopeId, syncId))
      .run();
  },
};
