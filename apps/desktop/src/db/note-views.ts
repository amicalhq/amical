import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { db } from "./index";
import {
  noteGenerations,
  noteRecordings,
  notes,
  noteTranscripts,
  noteViews,
  syncItemState,
  syncOutbox,
  type NoteGeneration,
  type NoteView,
} from "./schema";
import {
  endGenerationIn,
  OPEN_GENERATION_STATES,
  type GenerationProducer,
} from "./note-generations";
import {
  noteOwnerAccountId,
  visibleNotesWhere,
  visibleOwnerWhere,
} from "./settings-sync/notes";
import type { SyncDatabase } from "./settings-sync/types";
import { normalizeNoteMarkdown } from "../notes/markdown";
import type { NoteBody, NoteSaveResult } from "../notes/types";

export const SUMMARY_VIEW_KIND = "summary";
const VIEW_SCHEMA_VERSION = 1;
const VIEW_EDIT_MODE = "sync";
const VIEW_BODY_FORMAT = "markdown";

/** The id of the one summary view of a note. */
export function summaryViewId(noteId: string): string {
  return noteId;
}

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * Whether the text is not the result that a run wrote. A view with no known
 * result (it came from another device) counts as edited: the safe side.
 */
export function isViewEdited(
  view: Pick<NoteView, "content" | "generatedSha256">,
): boolean {
  return sha256(view.content) !== view.generatedSha256;
}

/** A view of a newer app version, or of a kind of body that this app cannot edit. */
export function isViewReadOnly(
  view: Pick<NoteView, "schemaVersion" | "editMode" | "bodyFormat">,
): boolean {
  return (
    view.schemaVersion > VIEW_SCHEMA_VERSION ||
    view.editMode !== VIEW_EDIT_MODE ||
    view.bodyFormat !== VIEW_BODY_FORMAT
  );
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
  /** The view had it already. */
  | "applied"
  /** The result waits: for the note, or for the user ("Update available"). */
  | "held"
  /** The result is of no use any more; the run is dismissed or superseded. */
  | "dropped"
  /** No result to apply. */
  | "none";

/**
 * Writes the result of a run that is done into its view. The only writer of
 * a result. Safe to call again for the same run. confirmed: the user said
 * that the result can replace the edits.
 */
export function applyGenerationResult(
  generationId: string,
  { confirmed = false }: { confirmed?: boolean } = {},
): ApplyOutcome {
  return db.transaction((tx) => {
    const byId = eq(noteGenerations.id, generationId);
    const generation = tx.select().from(noteGenerations).where(byId).get();
    if (generation?.state !== "done") return "none";
    const drop = (state: "dismissed" | "superseded"): ApplyOutcome => {
      tx.update(noteGenerations)
        .set({ state, resultContent: null })
        .where(byId)
        .run();
      return "dropped";
    };

    const status = noteStatus(generation.noteId, tx);
    if (status === "deleted") return drop("dismissed");
    // The note can still come by sync; the result is written then.
    if (status === "absent") return "held";

    const view = tx
      .select()
      .from(noteViews)
      .where(eq(noteViews.id, generation.viewId))
      .get();
    if (
      generation.appliedAtMs !== null ||
      view?.generationId === generationId
    ) {
      if (generation.appliedAtMs === null) {
        tx.update(noteGenerations)
          .set({ appliedAtMs: Date.now() })
          .where(byId)
          .run();
      }
      return "applied";
    }

    // A transcript that the run did not read: a run that reads it comes.
    if (hasUncoveredTranscript(tx, generation)) return drop("superseded");

    if (view) {
      if (isViewReadOnly(view)) return "held";
      const shown = tx
        .select()
        .from(noteGenerations)
        .where(eq(noteGenerations.id, view.generationId))
        .get();
      const order = resultOrder(shown, generation);
      if (order === "older") return drop("superseded");
      if (order === "hold") return "held";
      // The run of the text is not known here: no way to tell an edit.
      const edited = !shown || isViewEdited(view);
      if (edited && !confirmed) return "held";
    }

    const bodyFormat = generation.resultFormat ?? VIEW_BODY_FORMAT;
    const result = generation.resultContent ?? "";
    // In the form that the editor saves: a load and a save with no edit
    // then leaves the text, and its hash, as they are.
    const content =
      bodyFormat === VIEW_BODY_FORMAT ? normalizeNoteMarkdown(result) : result;
    const writtenAtMs = generation.completedAtMs ?? Date.now();
    const written = {
      content,
      generationId,
      generatedSha256: sha256(content),
      language: generation.language,
      bodyFormat,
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
          schemaVersion: VIEW_SCHEMA_VERSION,
          kind: generation.kind,
          editMode: VIEW_EDIT_MODE,
          createdAt: writtenAtMs,
          revision: 1,
        })
        .run();
    }
    tx.update(noteGenerations)
      .set({ appliedAtMs: Date.now() })
      .where(byId)
      .run();
    // The text of a result is kept for the run that the view shows, and for
    // a result that waits for the user.
    tx.update(noteGenerations)
      .set({ resultContent: null })
      .where(
        and(
          eq(noteGenerations.viewId, generation.viewId),
          ne(noteGenerations.id, generationId),
          or(
            isNotNull(noteGenerations.appliedAtMs),
            ne(noteGenerations.state, "done"),
          ),
        ),
      )
      .run();
    return "written";
  });
}

/**
 * Where a new result stands against the run that the view shows. The request
 * numbers of the two producers are never compared.
 */
function resultOrder(
  shown: NoteGeneration | undefined,
  next: NoteGeneration,
): "older" | "newer" | "hold" {
  const producer = next.producer as GenerationProducer;
  if (!shown) {
    // The view was made from inputs that the server does not have.
    const automatic = next.trigger === "auto" || next.trigger === "update";
    return producer === "cloud" && automatic ? "hold" : "newer";
  }
  if (shown.producer === producer) {
    return next.requestSeq > shown.requestSeq ? "newer" : "older";
  }
  // A local summary reads recordings that a cloud run cannot read.
  return producer === "cloud" ? "hold" : "newer";
}

/** A recording of the note has a final transcript that the run did not read. */
function hasUncoveredTranscript(
  database: SyncDatabase,
  generation: NoteGeneration,
): boolean {
  const finals = database
    .select({
      recordingId: noteTranscripts.recordingId,
      rev: noteTranscripts.rev,
    })
    .from(noteTranscripts)
    .innerJoin(
      noteRecordings,
      eq(noteRecordings.id, noteTranscripts.recordingId),
    )
    .where(
      and(
        eq(noteRecordings.noteId, generation.noteId),
        visibleOwnerWhere(noteRecordings.accountId),
        eq(noteTranscripts.state, "final"),
        eq(noteTranscripts.outcome, "ok"),
      ),
    )
    .all();
  const newest = new Map<string, number>();
  for (const { recordingId, rev } of finals) {
    newest.set(recordingId, Math.max(rev, newest.get(recordingId) ?? rev));
  }
  const read = generation.inputs.transcripts;
  return [...newest].some(
    ([recordingId, rev]) =>
      !read.some(
        (input) => input.recordingId === recordingId && input.rev === rev,
      ),
  );
}

/** The body of a view for the editor; the revision is its version. */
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
    remoteVersion: view.revision,
    origin: {
      accountId: view.accountId,
      title: "",
      icon: null,
      createdAtMs: view.createdAt,
      markdown: view.content,
      generationId: view.generationId,
    },
  };
}

/**
 * A save of the editor. The text of the user always wins the row. When a run
 * wrote its result under text that the editor had not saved yet, the view
 * goes back to the run that the editor started from, and the newer result
 * waits for the user.
 */
export function saveNoteViewBody(
  viewId: string,
  markdown: string,
  baseRevision?: number | null,
  baseGenerationId?: string,
): NoteSaveResult {
  return db.transaction((tx) => {
    const view = getNoteView(viewId, tx);
    if (!view) return { status: "deleted" };
    if (isViewReadOnly(view)) throw new Error("This summary is read-only");
    if (view.content === markdown) {
      return { status: "saved", remoteVersion: view.revision };
    }
    const resultWritten =
      baseRevision != null &&
      baseRevision !== view.revision &&
      baseGenerationId !== undefined &&
      baseGenerationId !== view.generationId;
    if (resultWritten) {
      tx.update(noteGenerations)
        .set({ appliedAtMs: null })
        .where(eq(noteGenerations.id, view.generationId))
        .run();
    }
    const revision = view.revision + 1;
    tx.update(noteViews)
      .set({
        content: markdown,
        updatedAt: Date.now(),
        revision,
        ...(resultWritten
          ? { generationId: baseGenerationId, generatedSha256: null }
          : {}),
      })
      .where(eq(noteViews.id, viewId))
      .run();
    return { status: "saved", remoteVersion: revision };
  });
}

/**
 * "Delete summary": the view goes, and so does each run of it that is open
 * or whose result waits. The recordings stay summarized, so no automatic run
 * writes the summary again. Returns the runs that were open.
 */
export function deleteNoteView(viewId: string): string[] {
  return db.transaction((tx) => {
    const ofView = and(
      eq(noteGenerations.viewId, viewId),
      visibleOwnerWhere(noteGenerations.accountId),
    );
    const open = tx
      .select({ id: noteGenerations.id })
      .from(noteGenerations)
      .where(
        and(ofView, inArray(noteGenerations.state, OPEN_GENERATION_STATES)),
      )
      .all()
      .map(({ id }) => id);
    for (const id of open) endGenerationIn(tx, id, "dismissed");
    tx.update(noteGenerations)
      .set({ state: "dismissed", resultContent: null })
      .where(
        and(
          ofView,
          eq(noteGenerations.state, "done"),
          isNull(noteGenerations.appliedAtMs),
        ),
      )
      .run();
    tx.delete(noteViews)
      .where(
        and(eq(noteViews.id, viewId), visibleOwnerWhere(noteViews.accountId)),
      )
      .run();
    return open;
  });
}

/** With the note: its views and its runs have no other owner. */
export function deleteNoteViewsOfNotes(
  database: SyncDatabase,
  noteIds: string[],
): void {
  if (noteIds.length === 0) return;
  database.delete(noteViews).where(inArray(noteViews.noteId, noteIds)).run();
  database
    .delete(noteGenerations)
    .where(inArray(noteGenerations.noteId, noteIds))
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

/** The sync form of a view. Fields that this app does not know pass through. */
export interface NoteViewPayload {
  id: string;
  noteId: string;
  schemaVersion: number;
  kind: string;
  language: string;
  editMode: string;
  body: { format: string; content: string };
  generationId: string;
  createdAtMs: number;
  updatedAtMs: number;
  [field: string]: unknown;
}

export function noteViewSyncPayload(view: NoteView): NoteViewPayload {
  return {
    ...view.extra,
    id: view.id,
    noteId: view.noteId,
    schemaVersion: view.schemaVersion,
    kind: view.kind,
    language: view.language,
    editMode: view.editMode,
    body: { format: view.bodyFormat, content: view.content },
    generationId: view.generationId,
    createdAtMs: view.createdAt,
    updatedAtMs: view.updatedAt,
  };
}

/** Writes a view that came by sync. */
export function applyNoteViewPayload(
  database: SyncDatabase,
  payload: NoteViewPayload,
): void {
  const {
    id,
    noteId,
    schemaVersion,
    kind,
    language,
    editMode,
    body,
    generationId,
    createdAtMs,
    updatedAtMs,
    ...extra
  } = payload;
  const before = database
    .select()
    .from(noteViews)
    .where(eq(noteViews.id, id))
    .get();
  const values = {
    noteId,
    schemaVersion,
    kind,
    language,
    editMode,
    bodyFormat: body.format,
    content: body.content,
    generationId,
    // The hash says which result the text is; it holds for that run only.
    generatedSha256:
      before?.generationId === generationId ? before.generatedSha256 : null,
    createdAt: createdAtMs,
    updatedAt: updatedAtMs,
    extra: Object.keys(extra).length > 0 ? extra : null,
  };
  if (before) {
    database
      .update(noteViews)
      .set({ ...values, revision: before.revision + 1 })
      .where(eq(noteViews.id, id))
      .run();
  } else {
    database
      .insert(noteViews)
      .values({ ...values, id, accountId: noteOwnerAccountId(), revision: 1 })
      .run();
  }
  // Another device wrote this result into the view: it does not wait here.
  database
    .update(noteGenerations)
    .set({ appliedAtMs: Date.now() })
    .where(
      and(
        eq(noteGenerations.id, generationId),
        isNull(noteGenerations.appliedAtMs),
      ),
    )
    .run();
}
