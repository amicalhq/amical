import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { noteDisplayTitle } from "../../notes/title";
import { syncPayloadError } from "../../types/settings-sync";
import {
  adoptNoteRecordings,
  removeRecordingsOfNote,
} from "../note-recordings";
import { deleteViewsOfNote } from "../note-view-rows";
import {
  notes,
  syncItemState,
  syncOutbox,
  type Note,
  type NoteSyncPayload,
} from "../schema";
import { enqueueLocalMutation, forgetItems } from "./mutations";
import {
  acceptedSyncVersion,
  isDeletedOnServer,
  itemWhere,
  outboxWhere,
} from "./query";
import type { SyncCollectionAdapter, SyncContext, SyncDatabase } from "./types";

/** What sync knows of a note, or of a view of a note. */
export function findNoteSyncState(
  database: SyncDatabase,
  item: Pick<Note, "id" | "accountId">,
  collection: "note" | "note_view" = "note",
) {
  if (!item.accountId) return null;
  return (
    database
      .select({ remoteVersion: syncItemState.noteRemoteVersion })
      .from(syncItemState)
      .where(
        itemWhere({
          scopeType: "user",
          scopeId: item.accountId,
          collection,
          syncId: item.id,
        }),
      )
      .get() ?? null
  );
}

/**
 * Where a note is on its way to the server of an account. ready: the server
 * has it, or only the server can say more: it has the delete, or the note is
 * not on this device. blocked: it cannot get there now, for example too large
 * or of another account; an edit can fix some of these.
 */
export function noteServerState(
  database: SyncDatabase,
  noteId: string,
  accountId: string,
): "ready" | "waiting" | "blocked" {
  const identity = {
    scopeType: "user" as const,
    scopeId: accountId,
    collection: "note" as const,
    syncId: noteId,
  };
  // A push acknowledgement sets the accepted state, also when a newer edit
  // waits.
  const accepted = acceptedSyncVersion(database, identity) !== null;
  if (accepted && !isDeletedOnServer(database, identity)) return "ready";
  const note = database
    .select({ accountId: notes.accountId, contentFormat: notes.contentFormat })
    .from(notes)
    .where(eq(notes.id, noteId))
    .get();
  if (!note) return "ready";
  // A note from before the sign-in gets the account with the next sync.
  if (
    (note.accountId !== null && note.accountId !== accountId) ||
    note.contentFormat !== "markdown-v1"
  )
    return "blocked";
  const pending = database
    .select({ reason: syncOutbox.blockedReason })
    .from(syncOutbox)
    .where(outboxWhere(identity))
    .get();
  if (pending?.reason) return "blocked";
  // Deleted on the server, and no edit of this device brings it back.
  return accepted && !pending ? "ready" : "waiting";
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
      const viewIds = deleteViewsOfNote(database, syncId);
      forgetItems(database, fence, "note_view", viewIds);
      // Audio can have no other copy, so it goes only with a delete, and not
      // because the server does not have the note.
      if (isDeletedOnServer(database, { ...fence, collection: "note", syncId }))
        removeRecordingsOfNote(database, syncId);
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
