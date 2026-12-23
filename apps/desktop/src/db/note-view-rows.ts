import { eq } from "drizzle-orm";
import { parseNoteViewSyncId } from "@amical/api-contracts/apps/v1";
import { noteGenerations, noteViews, type NoteView } from "./schema";
import type { SyncDatabase } from "./settings-sync/types";

// The rows of views, for the changes of this device (note-views.ts) and for
// the changes that come by sync (settings-sync).

/** The only writer of a view. The revision goes up only with a new text. */
export function writeViewRow(
  database: SyncDatabase,
  view: Omit<NoteView, "noteId" | "revision">,
): NoteView {
  const before = database
    .select({ content: noteViews.content, revision: noteViews.revision })
    .from(noteViews)
    .where(eq(noteViews.id, view.id))
    .get();
  const row: NoteView = {
    ...view,
    noteId: parseNoteViewSyncId(view.id).noteId,
    // A view that is made again must not have a revision of the old one.
    revision: before
      ? before.revision + (before.content === view.content ? 0 : 1)
      : Date.now(),
  };
  database
    .insert(noteViews)
    .values(row)
    .onConflictDoUpdate({ target: noteViews.id, set: row })
    .run();
  return row;
}

/** With the note: its views, whose ids are returned, and its runs. */
export function deleteViewsOfNote(
  database: SyncDatabase,
  noteId: string,
): string[] {
  database
    .delete(noteGenerations)
    .where(eq(noteGenerations.noteId, noteId))
    .run();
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
