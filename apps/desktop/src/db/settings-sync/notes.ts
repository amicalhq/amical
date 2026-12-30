import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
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
import { acceptedSyncVersion, itemWhere } from "./query";
import type {
  ReceivedPayload,
  SyncCollectionAdapter,
  SyncContext,
  SyncDatabase,
} from "./types";

export function findNoteSyncState(database: SyncDatabase, note: Note) {
  if (!note.userId) return null;
  return (
    database
      .select({ remoteVersion: syncItemState.noteRemoteVersion })
      .from(syncItemState)
      .where(
        itemWhere({
          scopeType: "user",
          scopeId: note.userId,
          collection: "note",
          syncId: note.id,
        }),
      )
      .get() ?? null
  );
}

/**
 * Whether the server has the note, or had it and deleted it. A note syncs as
 * Markdown or as a document, never as both.
 */
export const isNoteKnownToServer = (
  database: SyncDatabase,
  userId: string,
  noteId: string,
): boolean =>
  (["note", "note_v2"] as const).some(
    (collection) =>
      acceptedSyncVersion(database, {
        scopeType: "user",
        scopeId: userId,
        collection,
        syncId: noteId,
      }) !== null,
  );

/**
 * Where a note is on its way to the server of an account. ready: the server
 * has it, or only the server can say more, because the note is not on this
 * device. blocked: it cannot get there now, for example too large or of another
 * account; an edit can fix some of these.
 */
export function noteServerState(
  database: SyncDatabase,
  noteId: string,
  userId: string,
): "ready" | "waiting" | "blocked" {
  const note = database
    .select({ userId: notes.userId, contentFormat: notes.contentFormat })
    .from(notes)
    .where(eq(notes.id, noteId))
    .get();
  if (!note) return "ready";
  // A note from before the sign-in gets the account with the next sync.
  if (
    (note.userId !== null && note.userId !== userId) ||
    note.contentFormat !== "markdown-v1"
  )
    return "blocked";
  // A note that the server deleted is not here.
  if (isNoteKnownToServer(database, userId, noteId)) return "ready";
  const refused = database
    .select({ syncId: syncOutbox.syncId })
    .from(syncOutbox)
    .where(
      and(
        eq(syncOutbox.scopeType, "user"),
        eq(syncOutbox.scopeId, userId),
        inArray(syncOutbox.collection, ["note", "note_v2"]),
        eq(syncOutbox.syncId, noteId),
        isNotNull(syncOutbox.blockedReason),
      ),
    )
    .get();
  return refused ? "blocked" : "waiting";
}

/** The views go with their note, and the server does not report it. */
export function deleteNoteViews(
  database: SyncDatabase,
  { id, userId }: Pick<Note, "id" | "userId">,
): void {
  const viewIds = deleteViewsOfNote(database, id);
  if (!userId) return;
  const scope = { scopeType: "user" as const, scopeId: userId };
  forgetItems(database, scope, "note_view", viewIds);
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
  if (!note.userId) return;
  if (note.contentFormat !== "markdown-v1" && !deleted) return;
  const payload = deleted ? null : noteSyncPayload(note);
  enqueueLocalMutation(
    database,
    { scopeType: "user", scopeId: note.userId },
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
          scopeId: note.userId,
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
      userId: fence.scopeId,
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

const isNote = (userId: string, syncId: string) =>
  and(eq(notes.userId, userId), eq(notes.id, syncId));

/** Saves a note as the server has it. Null deletes the note. */
export function writeNote(
  database: SyncDatabase,
  userId: string,
  id: string,
  payload: ReceivedPayload<"note" | "note_v2"> | null,
): void {
  const where = isNote(userId, id);
  if (payload === null) {
    database.delete(notes).where(where).run();
    deleteNoteViews(database, { id, userId });
    // Audio can have no other copy, so it goes only with a delete, and not
    // because the server does not have the note.
    if (isNoteKnownToServer(database, userId, id))
      removeRecordingsOfNote(database, id);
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
      .values({ ...values, userId, id })
      .run();
}

export const noteAdapter: SyncCollectionAdapter<"note"> = {
  write: (database, fence, syncId, payload) =>
    writeNote(database, fence.scopeId, syncId, payload),

  claimRows(database, userId) {
    database.update(notes).set({ userId }).where(isNull(notes.userId)).run();
    adoptNoteRecordings(database, userId);
  },

  listUnsynced(database, userId) {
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
              eq(syncItemState.scopeId, userId),
              inArray(syncItemState.collection, ["note", "note_v2"]),
            ),
          ),
      );
    return database
      .select()
      .from(notes)
      .where(
        and(
          inArray(notes.id, unsyncedIds),
          or(isNull(notes.userId), eq(notes.userId, userId)),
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
