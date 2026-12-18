import { randomUUID } from "node:crypto";
import {
  NOTE_DOC_FORMAT,
  createNoteDoc,
  mergeNoteDocs,
  noteDocToMarkdown,
} from "@amical/note-doc";
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { NOTE_SKILL_IDS, noteViewSyncId } from "@amical/api-contracts/apps/v1";
import { db } from "./index";
import { isEditedText, lastWrittenRun, runOfText } from "./note-generations";
import { writeViewRow } from "./note-view-rows";
import {
  noteGenerations,
  notes,
  noteViews,
  type NoteGeneration,
  type NoteView,
} from "./schema";
import { findPending } from "./settings-sync/canonical";
import { isReadOnlyDoc } from "./settings-sync/note-docs";
import { queueNoteView } from "./settings-sync/note-views";
import { acceptedSyncVersion } from "./settings-sync/query";
import type { SyncDatabase } from "./settings-sync/types";
import {
  noteOwnerAccountId,
  visibleNotesWhere,
  visibleOwnerWhere,
} from "./user-data-account";
import { markdownDocOf } from "../notes/markdown-docs";
import type { NoteBody, NoteDocState, NoteSaveResult } from "../notes/types";

/** The id of the one summary of a note. */
export const summaryViewId = (noteId: string): string =>
  noteViewSyncId(noteId, NOTE_SKILL_IDS.summary);

const viewRow = (viewId: string, database: SyncDatabase) =>
  database.select().from(noteViews).where(eq(noteViews.id, viewId)).get();

/** A view of the user that is signed in, as sync knows it. */
function syncIdentity(viewId: string) {
  const scopeId = noteOwnerAccountId();
  return (
    scopeId && {
      scopeType: "user" as const,
      scopeId,
      collection: "note_view" as const,
      syncId: viewId,
    }
  );
}

/** What the user did to a view; nothing happens by itself to it then. */
export function userChangeOf(
  viewId: string,
  database: SyncDatabase = db,
): "edited" | "deleted" | null {
  const view = viewRow(viewId, database);
  if (view) {
    const run = runOfText(viewId, view.generationId, database);
    return isEditedText(run, view.content) ? "edited" : null;
  }
  const run = lastWrittenRun(viewId, database);
  const identity = syncIdentity(viewId);
  // A view that the server has or had, and that is not here, is deleted.
  return run || (identity && acceptedSyncVersion(database, identity) !== null)
    ? "deleted"
    : null;
}

/**
 * The version that the server has of a view of the signed-in user, also of a
 * delete; null when it has none. waiting: a change of this device is not
 * uploaded yet. Null without a signed-in user.
 */
export function serverViewState(
  viewId: string,
): { version: number | null; waiting: boolean } | null {
  const identity = syncIdentity(viewId);
  if (!identity) return null;
  return {
    version: acceptedSyncVersion(db, identity),
    waiting: !!findPending(db, identity),
  };
}

/** The view, when this user sees its note. */
export function getNoteView(
  viewId: string,
  database: SyncDatabase = db,
): NoteView | null {
  const row = database
    .select({ view: noteViews })
    .from(noteViews)
    .innerJoin(notes, eq(notes.id, noteViews.noteId))
    .where(
      and(
        eq(noteViews.id, viewId),
        visibleOwnerWhere(noteViews.accountId),
        visibleNotesWhere(),
      ),
    )
    .get();
  return row?.view ?? null;
}

const visibleNote = (noteId: string, database: SyncDatabase) =>
  database
    .select({ accountId: notes.accountId })
    .from(notes)
    .where(and(eq(notes.id, noteId), visibleNotesWhere()))
    .get();

/** A change that was made on this device: the row, and its upload. */
const changeView = (
  database: SyncDatabase,
  view: Parameters<typeof writeViewRow>[1],
) => queueNoteView(database, writeViewRow(database, view));

type ApplyOutcome =
  /** The view has the result now. */
  | "written"
  /** The view stays as it is, and the result is of no use any more. */
  | "dropped"
  /** The note is not on this device (yet). */
  | "waiting";

/**
 * Writes the result of a run that is done into its view. The only writer of
 * a result. An automatic result never touches what the user changed; one
 * that the user asked for replaces an edited view only at the revision that
 * the user agreed to replace.
 */
export function applyGenerationResult(
  generation: NoteGeneration,
): ApplyOutcome {
  return db.transaction((tx) => {
    const note = visibleNote(generation.noteId, tx);
    if (!note) return "waiting";
    const byId = eq(noteGenerations.id, generation.id);
    const view = viewRow(generation.viewId, tx);
    const change = userChangeOf(generation.viewId, tx);
    const agreed =
      generation.trigger === "user" &&
      (change === "deleted" || generation.replacesRevision === view?.revision);
    if (isReadOnlyDoc(view) || (change !== null && !agreed)) {
      tx.update(noteGenerations)
        .set({ state: "superseded", resultContent: null })
        .where(byId)
        .run();
      return "dropped";
    }

    const state = createNoteDoc(generation.resultContent ?? "");
    // The Markdown that an editor also makes of this document.
    const content = noteDocToMarkdown(state);
    changeView(tx, {
      id: generation.viewId,
      // Without an account before its note has one: it must not upload first.
      accountId: (view ?? note).accountId,
      language: generation.language,
      content,
      generationId: null,
      createdAt: view?.createdAt ?? generation.completedAtMs ?? Date.now(),
      // A new text is a new document: it must not merge with the old text.
      docId: randomUUID(),
      format: NOTE_DOC_FORMAT,
      state: Buffer.from(state),
    });
    tx.update(noteGenerations)
      .set({ appliedAtMs: Date.now(), resultContent: content })
      .where(byId)
      .run();
    tx.update(noteGenerations)
      .set({ resultContent: null })
      .where(
        and(
          eq(noteGenerations.viewId, generation.viewId),
          ne(noteGenerations.id, generation.id),
          isNotNull(noteGenerations.appliedAtMs),
        ),
      )
      .run();
    return "written";
  });
}

/** The body of a view for the editor. */
export function loadNoteViewBody(viewId: string): NoteBody {
  const view = getNoteView(viewId);
  if (!view) return { status: "deleted", noteId: viewId };
  const isReadOnly = isReadOnlyDoc(view);
  const { docId, state } = isReadOnly
    ? markdownDocOf(viewId, view.content)
    : view;
  return {
    status: "ready",
    noteId: viewId,
    docId,
    state: new Uint8Array(state),
    isReadOnly,
  };
}

/** Merges the document of an editor into a view. */
export function saveNoteViewBody(
  viewId: string,
  edited: NoteDocState,
): NoteSaveResult {
  return db.transaction((tx) => {
    const view = getNoteView(viewId, tx);
    if (!view) return { status: "deleted" };
    // A new text replaced the document of the editor, so its edit is dropped.
    if (isReadOnlyDoc(view) || edited.docId !== view.docId)
      return { status: "saved" };
    const { state, markdown, isChanged } = mergeNoteDocs(
      view.state,
      edited.state,
    );
    // The document can change without the text, for example after an undo.
    if (isChanged)
      changeView(tx, {
        ...view,
        content: markdown ?? view.content,
        state: Buffer.from(state),
      });
    return { status: "saved" };
  });
}

/** "Delete summary". */
export function deleteNoteView(viewId: string): void {
  db.transaction((tx) => {
    const view = tx
      .delete(noteViews)
      .where(
        and(eq(noteViews.id, viewId), visibleOwnerWhere(noteViews.accountId)),
      )
      .returning()
      .get();
    if (view) queueNoteView(tx, view, true);
  });
}
