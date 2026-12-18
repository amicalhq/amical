import { and, eq, isNull, or } from "drizzle-orm";
import {
  parseNoteViewSyncId,
  type NoteViewPayload,
} from "@amical/api-contracts/apps/v1";
import { logger } from "../../main/logger";
import { isEditedText, runOfText } from "../note-generations";
import { writeViewRow } from "../note-view-rows";
import {
  noteGenerations,
  notes,
  noteViews,
  syncItemState,
  type NoteView,
} from "../schema";
import { enqueueLocalMutation } from "./mutations";
import { preserveNoteConflict } from "./notes";
import { isDeletedInSync, isDeletedOnServer, itemWhere } from "./query";
import type {
  SyncCollectionAdapter,
  SyncContext,
  SyncDatabase,
  SyncItemIdentity,
} from "./types";

/** A view in its sync form. The id has the note and the skill. */
export function noteViewSyncPayload(view: NoteView): NoteViewPayload {
  return {
    schemaVersion: view.schemaVersion,
    language: view.language,
    body: { format: view.bodyFormat, content: view.content },
    generationId: view.generationId,
    createdAtMs: view.createdAt,
    updatedAtMs: view.updatedAt,
    // A view with other values is read-only here, so it is never uploaded.
  } as NoteViewPayload;
}

/** Queues a change that was made on this device. A null payload is a delete. */
export function recordNoteViewMutation(
  database: SyncDatabase,
  view: NoteView,
  payload: NoteViewPayload | null = noteViewSyncPayload(view),
): void {
  if (!view.accountId) return;
  enqueueLocalMutation(
    database,
    { scopeType: "user", scopeId: view.accountId },
    "note_view",
    view.id,
    payload,
  );
}

/** Keeps the text of a view, which another text replaces, as a new note. */
export function preserveNoteViewConflict(
  database: SyncDatabase,
  fence: SyncContext,
  viewId: string,
  { body, createdAtMs, updatedAtMs }: NoteViewPayload,
): void {
  const note = database
    .select({ title: notes.title, icon: notes.icon })
    .from(notes)
    .where(eq(notes.id, parseNoteViewSyncId(viewId).noteId))
    .get();
  preserveNoteConflict(database, fence, {
    schemaVersion: 1,
    title: note?.title ?? "",
    icon: note?.icon ?? null,
    body,
    createdAtMs,
    updatedAtMs,
  });
}

/** The note of a view, as sync knows it. */
const noteOf = (
  { scopeType, scopeId }: SyncContext,
  viewId: string,
): SyncItemIdentity => ({
  scopeType,
  scopeId,
  collection: "note",
  syncId: parseNoteViewSyncId(viewId).noteId,
});

export const noteViewAdapter: SyncCollectionAdapter<"note_view"> = {
  write(database, fence, viewId, payload) {
    if (payload === null) {
      database.delete(noteViews).where(eq(noteViews.id, viewId)).run();
      return;
    }
    // One pull can have a deleted note and its view. A view without its note is
    // hidden: the note can still come, or its delete can lose on the server.
    if (isDeletedOnServer(database, noteOf(fence, viewId))) return;
    writeViewRow(database, viewId, fence.scopeId, payload);
  },

  claimRows(database, accountId) {
    for (const table of [noteViews, noteGenerations])
      database
        .update(table)
        .set({ accountId })
        .where(isNull(table.accountId))
        .run();
  },

  listUnsynced(database, accountId) {
    return database
      .select({ view: noteViews })
      .from(noteViews)
      .leftJoin(
        syncItemState,
        itemWhere({
          scopeType: "user",
          scopeId: accountId,
          collection: "note_view",
          syncId: noteViews.id,
        }),
      )
      .where(
        and(
          isNull(syncItemState.syncId),
          or(isNull(noteViews.accountId), eq(noteViews.accountId, accountId)),
        ),
      )
      .all()
      .map(({ view }) => ({
        syncId: view.id,
        payload: noteViewSyncPayload(view),
      }));
  },

  onLost(database, fence, { syncId, lost, base, server }) {
    // A view goes with its note, also with an edit that was not uploaded.
    if (isDeletedInSync(database, noteOf(fence, syncId))) return;

    const uploadAgain = () => {
      noteViewAdapter.write(database, fence, syncId, lost);
      enqueueLocalMutation(database, fence, "note_view", syncId, lost);
    };
    const remote = server?.payload ?? null;
    if (lost === null) {
      // The delete is also for a new AI result of the server. Any other text
      // can be one that the user edited on another device.
      const newRun = remote?.generationId ?? null;
      if (newRun !== null && newRun !== base?.generationId) uploadAgain();
      return;
    }

    const run = runOfText(syncId, lost.generationId, database);
    const isEdited = isEditedText(run, lost.body.content);
    if (remote) {
      // An AI text that nobody edited can be written again.
      if (isEdited && remote.body.content !== lost.body.content)
        preserveNoteViewConflict(database, fence, syncId, lost);
      return;
    }
    // No item on the server: the note was deleted and came back. Else the view
    // or its note was deleted: an edit, or a result that the user asked for,
    // wins. If it was the note, the next pull deletes the view here too.
    if (server === null || isEdited || run?.trigger === "user") uploadAgain();
  },

  onReject(_database, _fence, viewId, { reason }) {
    logger.main.warn("A summary stays on this device until the next edit", {
      viewId,
      reason,
    });
  },
};
