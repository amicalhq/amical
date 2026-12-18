import { and, eq, isNotNull, ne } from "drizzle-orm";
import {
  NOTE_SKILL_IDS,
  NoteViewPayloadSchema,
  noteViewSyncId,
  parseNoteViewSyncId,
  type NoteViewPayload,
} from "@amical/api-contracts/apps/v1";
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
import {
  noteViewSyncPayload,
  preserveNoteViewConflict,
  recordNoteViewMutation,
} from "./settings-sync/note-views";
import { findNoteSyncState } from "./settings-sync/notes";
import {
  acceptedSyncVersion,
  isDeletedInSync,
  waitingChange,
} from "./settings-sync/query";
import type { SyncDatabase, SyncItemIdentity } from "./settings-sync/types";
import {
  noteOwnerAccountId,
  visibleNotesWhere,
  visibleOwnerWhere,
} from "./user-data-account";
import { normalizeNoteMarkdown } from "../notes/markdown";
import type { NoteBody, NoteSaveResult } from "../notes/types";

/** The id of the one summary of a note. */
export const summaryViewId = (noteId: string): string =>
  noteViewSyncId(noteId, NOTE_SKILL_IDS.summary);

const viewRow = (viewId: string, database: SyncDatabase) =>
  database.select().from(noteViews).where(eq(noteViews.id, viewId)).get();

/** An item of the user that is signed in, as sync knows it. */
function syncIdentity(
  collection: "note" | "note_view",
  syncId: string,
): SyncItemIdentity | null {
  const scopeId = noteOwnerAccountId();
  return scopeId ? { scopeType: "user", scopeId, collection, syncId } : null;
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
  const identity = syncIdentity("note_view", viewId);
  return run || (identity && isDeletedInSync(database, identity))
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
  const identity = syncIdentity("note_view", viewId);
  if (!identity) return null;
  return {
    version: acceptedSyncVersion(db, identity),
    waiting: waitingChange(db, identity) !== null,
  };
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

const visibleNote = (noteId: string, database: SyncDatabase) =>
  database
    .select({ accountId: notes.accountId })
    .from(notes)
    .where(and(eq(notes.id, noteId), visibleNotesWhere()))
    .get();

/** A new text that was made on this device: the row, and its upload. */
function changeView(
  database: SyncDatabase,
  viewId: string,
  accountId: string | null,
  payload: NoteViewPayload,
): void {
  const view = writeViewRow(database, viewId, accountId, payload);
  recordNoteViewMutation(database, view);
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
    const note = visibleNote(generation.noteId, tx);
    if (!note) return "waiting";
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
    // A view has no account before its note has one: it must not upload first.
    changeView(tx, generation.viewId, (view ?? note).accountId, {
      schemaVersion: 1,
      language: generation.language,
      body: { format: "markdown", content },
      generationId: null,
      createdAtMs: view?.createdAt ?? writtenAtMs,
      updatedAtMs: writtenAtMs,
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

/** The version of the last change that came from another device. */
const remoteVersionOf = (
  view: Pick<NoteView, "id" | "accountId">,
  database: SyncDatabase = db,
) => findNoteSyncState(database, view, "note_view")?.remoteVersion ?? null;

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
  return {
    status: "ready",
    noteId: viewId,
    markdown: view.content,
    remoteVersion: remoteVersionOf(view),
  };
}

/**
 * A save of the editor. The text of the user always wins the row, also over
 * a result that a run wrote while the editor held text. A text of another
 * device that came meanwhile is kept as a note.
 * expectedRemoteVersion: the remoteVersion of the body that the editor has.
 */
export function saveNoteViewBody(
  viewId: string,
  markdown: string,
  expectedRemoteVersion?: number | null,
): NoteSaveResult {
  return db.transaction((tx) => {
    const view = getNoteView(viewId, tx);
    if (!view)
      return saveDeletedView(tx, viewId, markdown, expectedRemoteVersion);
    if (isViewReadOnly(view)) throw new Error("This summary is read-only");
    const remoteVersion = remoteVersionOf(view, tx);
    if (view.content === markdown) return { status: "saved", remoteVersion };

    const stored = noteViewSyncPayload(view);
    const identity = syncIdentity("note_view", viewId);
    const madeCopy =
      identity !== null &&
      expectedRemoteVersion !== undefined &&
      expectedRemoteVersion !== remoteVersion &&
      // With a waiting change, the row has a text of this device.
      waitingChange(tx, identity) === null &&
      userChangeOf(viewId, tx) === "edited";
    if (madeCopy) {
      const fence = { ...identity, accountId: identity.scopeId };
      preserveNoteViewConflict(tx, fence, viewId, stored);
    }
    changeView(tx, viewId, view.accountId, {
      ...stored,
      body: { format: "markdown", content: markdown },
      updatedAtMs: Date.now(),
    });
    return { status: "saved", remoteVersion, madeCopy };
  });
}

/**
 * The editor held text when the view was deleted. The text wins over a delete
 * that came from another device meanwhile, but not over one on this device.
 */
function saveDeletedView(
  database: SyncDatabase,
  viewId: string,
  markdown: string,
  expectedRemoteVersion?: number | null,
): NoteSaveResult {
  const identity = syncIdentity("note_view", viewId);
  if (!identity || expectedRemoteVersion === undefined)
    return { status: "deleted" };
  const accountId = identity.scopeId;
  const remoteVersion = remoteVersionOf({ id: viewId, accountId }, database);
  if (
    expectedRemoteVersion === remoteVersion ||
    waitingChange(database, identity) !== null ||
    !visibleNote(parseNoteViewSyncId(viewId).noteId, database)
  )
    return { status: "deleted" };
  const nowMs = Date.now();
  changeView(database, viewId, accountId, {
    schemaVersion: 1,
    language: lastWrittenRun(viewId, database)?.language ?? "auto",
    body: { format: "markdown", content: markdown },
    generationId: null,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  });
  return { status: "saved", remoteVersion };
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
    if (view) recordNoteViewMutation(tx, view, null);
  });
}
