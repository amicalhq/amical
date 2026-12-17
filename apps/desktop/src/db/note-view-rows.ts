import { eq } from "drizzle-orm";
import { parseNoteViewSyncId } from "@amical/api-contracts/apps/v1";
import { noteGenerations, noteViews, type NoteView } from "./schema";
import type { ReceivedPayload, SyncDatabase } from "./settings-sync/types";

// The rows of views, for the changes of this device (note-views.ts) and for
// the changes that come by sync (settings-sync).

/** The only writer of a text. The revision goes up only with a new text. */
export function writeViewRow(
  database: SyncDatabase,
  viewId: string,
  accountId: string | null,
  payload: ReceivedPayload<"note_view">,
): NoteView {
  const before = database
    .select({ content: noteViews.content, revision: noteViews.revision })
    .from(noteViews)
    .where(eq(noteViews.id, viewId))
    .get();
  const { content } = payload.body;
  const values = {
    accountId,
    noteId: parseNoteViewSyncId(viewId).noteId,
    schemaVersion: payload.schemaVersion,
    language: payload.language,
    bodyFormat: payload.body.format,
    content,
    generationId: payload.generationId,
    createdAt: payload.createdAtMs,
    updatedAt: payload.updatedAtMs,
    // A view that is made again must not have a revision of the old one.
    revision: before
      ? before.revision + (before.content === content ? 0 : 1)
      : Date.now(),
  };
  return database
    .insert(noteViews)
    .values({ ...values, id: viewId })
    .onConflictDoUpdate({ target: noteViews.id, set: values })
    .returning()
    .get();
}

export function deleteRunsOfNote(database: SyncDatabase, noteId: string): void {
  database
    .delete(noteGenerations)
    .where(eq(noteGenerations.noteId, noteId))
    .run();
}

/** With the note: its views, whose ids are returned, and its runs. */
export function deleteViewsOfNote(
  database: SyncDatabase,
  noteId: string,
): string[] {
  deleteRunsOfNote(database, noteId);
  return database
    .delete(noteViews)
    .where(eq(noteViews.noteId, noteId))
    .returning({ id: noteViews.id })
    .all()
    .map(({ id }) => id);
}

/** At sign-out: the views come back by sync; a run belongs to its view. */
export function deleteAllNoteViews(database: SyncDatabase): void {
  database.delete(noteViews).run();
  database.delete(noteGenerations).run();
}
