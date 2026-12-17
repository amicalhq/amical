import { and, eq, isNotNull, isNull, ne } from "drizzle-orm";
import {
  NOTE_SKILL_IDS,
  NoteViewPayloadSchema,
  noteViewSyncId,
  parseNoteViewSyncId,
  type NoteViewResponsePayload,
} from "@amical/api-contracts/apps/v1";
import { db } from "./index";
import {
  noteGenerations,
  notes,
  noteViews,
  syncItemState,
  syncOutbox,
  type NoteGeneration,
  type NoteView,
} from "./schema";
import { getNoteGeneration } from "./note-generations";
import {
  noteOwnerAccountId,
  visibleNotesWhere,
  visibleOwnerWhere,
} from "./settings-sync/notes";
import type { SyncDatabase } from "./settings-sync/types";
import { normalizeNoteMarkdown } from "../notes/markdown";
import type { NoteBody, NoteSaveResult } from "../notes/types";

/** The id of the one summary of a note. */
export const summaryViewId = (noteId: string): string =>
  noteViewSyncId(noteId, NOTE_SKILL_IDS.summary);

const viewRow = (viewId: string, database: SyncDatabase) =>
  database.select().from(noteViews).where(eq(noteViews.id, viewId)).get();

/**
 * What the user did to a view; nothing happens by itself to it then. A text
 * that no run of this device wrote counts as edited: the safe side.
 */
export function userChangeOf(
  viewId: string,
  database: SyncDatabase = db,
): "edited" | "deleted" | null {
  const view = viewRow(viewId, database);
  if (view) {
    const run =
      view.localGenerationId !== null &&
      getNoteGeneration(view.localGenerationId, database);
    return run && run.resultContent === view.content ? null : "edited";
  }
  const written = database
    .select({ id: noteGenerations.id })
    .from(noteGenerations)
    .where(
      and(
        eq(noteGenerations.viewId, viewId),
        isNotNull(noteGenerations.appliedAtMs),
      ),
    )
    .get();
  return written ? "deleted" : null;
}

/** A view that this app cannot write, for example of a newer app version. */
export function isViewReadOnly(view: NoteView): boolean {
  const { body, ...payload } = noteViewSyncPayload(view);
  // Without the text: a text that is too long can still be made shorter.
  return !NoteViewPayloadSchema.safeParse({
    ...payload,
    body: { ...body, content: "" },
  }).success;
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

export type NoteStatus = "present" | "deleted" | "absent";

/**
 * present: this user sees the note. deleted: no row, and sync knows of a
 * delete (done, or waiting to upload). absent: no row and no sign of a
 * delete, so the note can still come.
 */
export function noteStatus(
  noteId: string,
  database: SyncDatabase = db,
): NoteStatus {
  const note = database
    .select({ id: notes.id })
    .from(notes)
    .where(and(eq(notes.id, noteId), visibleNotesWhere()))
    .get();
  if (note) return "present";
  const tombstone = database
    .select({ syncId: syncItemState.syncId })
    .from(syncItemState)
    .where(
      and(
        eq(syncItemState.collection, "note"),
        eq(syncItemState.syncId, noteId),
        isNull(syncItemState.acceptedPayload),
        isNotNull(syncItemState.acceptedSyncVersion),
      ),
    )
    .get();
  const pendingDelete = database
    .select({ syncId: syncOutbox.syncId })
    .from(syncOutbox)
    .where(
      and(
        eq(syncOutbox.collection, "note"),
        eq(syncOutbox.syncId, noteId),
        isNull(syncOutbox.desiredPayload),
      ),
    )
    .get();
  return tombstone || pendingDelete ? "deleted" : "absent";
}

export type ApplyOutcome =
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
    if (noteStatus(generation.noteId, tx) !== "present") return "waiting";
    const byId = eq(noteGenerations.id, generation.id);
    const view = viewRow(generation.viewId, tx);
    const change = userChangeOf(generation.viewId, tx);
    const agreed =
      generation.trigger === "user" &&
      (change === "deleted" || generation.replacesRevision === view?.revision);
    if ((view && isViewReadOnly(view)) || (change !== null && !agreed)) {
      tx.update(noteGenerations)
        .set({ state: "superseded", resultContent: null })
        .where(byId)
        .run();
      return "dropped";
    }

    // In the form that the editor saves: a load and a save with no edit
    // then leaves the text as it is.
    const content = normalizeNoteMarkdown(generation.resultContent ?? "");
    const writtenAtMs = generation.completedAtMs ?? Date.now();
    const written = {
      content,
      generationId: null,
      localGenerationId: generation.id,
      language: generation.language,
      updatedAt: writtenAtMs,
    };
    if (view) {
      tx.update(noteViews)
        .set({ ...written, revision: view.revision + 1 })
        .where(eq(noteViews.id, view.id))
        .run();
    } else {
      tx.insert(noteViews)
        .values({
          ...written,
          id: generation.viewId,
          accountId: generation.accountId,
          noteId: generation.noteId,
          schemaVersion: 1,
          bodyFormat: "markdown",
          createdAt: writtenAtMs,
          revision: 1,
        })
        .run();
    }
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
  if (isViewReadOnly(view)) {
    return {
      status: "blocked",
      noteId: viewId,
      reason: "This summary needs a newer version of the app",
    };
  }
  return { status: "ready", noteId: viewId, markdown: view.content };
}

/**
 * A save of the editor. The text of the user always wins the row, also over
 * a result that a run wrote while the editor held text.
 */
export function saveNoteViewBody(
  viewId: string,
  markdown: string,
): NoteSaveResult {
  return db.transaction((tx) => {
    const view = getNoteView(viewId, tx);
    if (!view) return { status: "deleted" };
    if (isViewReadOnly(view)) throw new Error("This summary is read-only");
    if (view.content !== markdown) {
      tx.update(noteViews)
        .set({
          content: markdown,
          updatedAt: Date.now(),
          revision: view.revision + 1,
        })
        .where(eq(noteViews.id, viewId))
        .run();
    }
    return { status: "saved" };
  });
}

/** "Delete summary". */
export function deleteNoteView(viewId: string): void {
  db.delete(noteViews)
    .where(
      and(eq(noteViews.id, viewId), visibleOwnerWhere(noteViews.accountId)),
    )
    .run();
}

/** With the note: its views and its runs have no other owner. */
export function deleteViewsOfNote(
  database: SyncDatabase,
  noteId: string,
): void {
  database.delete(noteViews).where(eq(noteViews.noteId, noteId)).run();
  database
    .delete(noteGenerations)
    .where(eq(noteGenerations.noteId, noteId))
    .run();
}

/** At sign-out: the views come back by sync; a run belongs to its view. */
export function deleteAllNoteViews(database: SyncDatabase): void {
  database.delete(noteViews).run();
  database.delete(noteGenerations).run();
}

/** At sign-in: rows made while nobody was signed in get the account. */
export function adoptNoteViews(
  database: SyncDatabase,
  accountId: string,
): void {
  database
    .update(noteViews)
    .set({ accountId })
    .where(isNull(noteViews.accountId))
    .run();
  database
    .update(noteGenerations)
    .set({ accountId })
    .where(isNull(noteGenerations.accountId))
    .run();
}

/** The sync form of a view. The id has the note and the skill. */
export function noteViewSyncPayload(view: NoteView): NoteViewResponsePayload {
  return {
    schemaVersion: view.schemaVersion,
    language: view.language,
    body: { format: view.bodyFormat, content: view.content },
    generationId: view.generationId,
    createdAtMs: view.createdAt,
    updatedAtMs: view.updatedAt,
  };
}

/**
 * Writes a view that came by sync. A view of a note that is deleted here is
 * dropped: one pull can have both. A view can come before its note.
 */
export function applyNoteViewPayload(
  database: SyncDatabase,
  viewId: string,
  payload: NoteViewResponsePayload,
): void {
  const { noteId } = parseNoteViewSyncId(viewId);
  if (noteStatus(noteId, database) === "deleted") return;
  const before = viewRow(viewId, database);
  const values = {
    noteId,
    schemaVersion: payload.schemaVersion,
    language: payload.language,
    bodyFormat: payload.body.format,
    content: payload.body.content,
    generationId: payload.generationId,
    localGenerationId:
      payload.generationId === null
        ? (before?.localGenerationId ?? null)
        : null,
    createdAt: payload.createdAtMs,
    updatedAt: payload.updatedAtMs,
  };
  if (before) {
    database
      .update(noteViews)
      .set({
        ...values,
        // The same text again, for example after an upload, is no new one.
        revision: before.revision + (before.content === values.content ? 0 : 1),
      })
      .where(eq(noteViews.id, viewId))
      .run();
  } else {
    database
      .insert(noteViews)
      .values({
        ...values,
        id: viewId,
        accountId: noteOwnerAccountId(),
        revision: 1,
      })
      .run();
  }
}
