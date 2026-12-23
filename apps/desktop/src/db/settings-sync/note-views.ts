import { and, eq, isNull, or } from "drizzle-orm";
import {
  parseNoteViewSyncId,
  type NoteViewPayload,
} from "@amical/api-contracts/apps/v1";
import { logger } from "../../main/logger";
import { writeViewRow } from "../note-view-rows";
import {
  noteGenerations,
  notes,
  noteViews,
  syncItemState,
  type NoteView,
} from "../schema";
import { enqueueLocalMutation } from "./mutations";
import { docPayload } from "./note-docs";
import { isNoteKnownToServer } from "./notes";
import { itemWhere } from "./query";
import type { SyncCollectionAdapter, SyncDatabase } from "./types";

/** A view as this app sends it. The id has the note and the skill. */
const noteViewSyncPayload = (view: NoteView): NoteViewPayload => ({
  doc: docPayload(view),
  language: view.language,
  createdAtMs: view.createdAt,
});

/** Puts a view that this device changed or deleted in the upload queue. */
export function queueNoteView(
  database: SyncDatabase,
  view: NoteView,
  isDeleted = false,
): void {
  if (!view.accountId) return;
  enqueueLocalMutation(
    database,
    { scopeType: "user", scopeId: view.accountId },
    "note_view",
    view.id,
    isDeleted ? null : noteViewSyncPayload(view),
  );
}

export const noteViewAdapter: SyncCollectionAdapter<"note_view"> = {
  docIdOf: ({ doc }) => doc.docId,

  write(database, { scopeId }, viewId, payload) {
    if (payload === null) {
      database.delete(noteViews).where(eq(noteViews.id, viewId)).run();
      return;
    }
    // One pull can have a deleted note and its view. A note that is only not
    // here yet can still come, so its view stays, hidden.
    const { noteId } = parseNoteViewSyncId(viewId);
    const note = database
      .select({ id: notes.id })
      .from(notes)
      .where(eq(notes.id, noteId))
      .get();
    if (!note && isNoteKnownToServer(database, scopeId, noteId)) return;
    writeViewRow(database, {
      id: viewId,
      accountId: scopeId,
      language: payload.language,
      content: payload.body.content,
      generationId: payload.generationId,
      createdAt: payload.createdAtMs,
      docId: payload.doc.docId,
      format: payload.doc.format,
      state: Buffer.from(payload.doc.state, "base64"),
    });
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

  onReject(_database, _fence, viewId, { reason }) {
    logger.main.warn("A summary stays on this device until the next edit", {
      viewId,
      reason,
    });
  },
};
