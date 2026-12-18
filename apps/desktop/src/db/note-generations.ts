import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { parseNoteViewSyncId } from "@amical/api-contracts/apps/v1";
import { db } from "./index";
import {
  noteGenerations,
  noteRecordings,
  type NewNoteGeneration,
  type NoteGeneration,
} from "./schema";
import { visibleOwnerWhere } from "./user-data-account";
import type { SyncDatabase } from "./settings-sync/types";

export type GenerationProducer = "local" | "cloud";
/** user: Regenerate, another language, "Write summary", "Try again". */
export type GenerationTrigger = "auto" | "user";
/** Open text in the row; the UI has a text for each of these. */
export type GenerationErrorCode =
  | "no_language_model"
  | "local_models_unsupported"
  | "model_failed"
  | "context_overflow"
  | "provider_failed";

/** A run in one of these states can still give a result. */
export const OPEN_GENERATION_STATES = [
  "queued",
  "waiting_transcript",
  "running",
];
/** How an open run can end. A row that ended never changes its state again. */
export type GenerationEnd = "done" | "failed" | "cancelled";

export const isOpenGeneration = ({ state }: Pick<NoteGeneration, "state">) =>
  OPEN_GENERATION_STATES.includes(state);

// Rows of another owner are kept on the device but never used.
const ownedWhere = () => visibleOwnerWhere(noteGenerations.accountId);
const openWhere = (id: string) =>
  and(
    eq(noteGenerations.id, id),
    inArray(noteGenerations.state, OPEN_GENERATION_STATES),
  );

export function getNoteGeneration(
  id: string,
  database: SyncDatabase = db,
): NoteGeneration | null {
  return (
    database
      .select()
      .from(noteGenerations)
      .where(and(eq(noteGenerations.id, id), ownedWhere()))
      .get() ?? null
  );
}

/** The runs of a note, in the order of their requests. */
export function listNoteGenerations(noteId: string): NoteGeneration[] {
  return db
    .select()
    .from(noteGenerations)
    .where(and(eq(noteGenerations.noteId, noteId), ownedWhere()))
    .orderBy(asc(noteGenerations.createdAtMs), asc(sql`rowid`))
    .all();
}

/** The last run of this device that wrote the view. Only it has its text. */
export const lastWrittenRun = (
  viewId: string,
  database: SyncDatabase = db,
): NoteGeneration | undefined =>
  database
    .select()
    .from(noteGenerations)
    .where(
      and(
        // The index is on the note.
        eq(noteGenerations.noteId, parseNoteViewSyncId(viewId).noteId),
        eq(noteGenerations.viewId, viewId),
        eq(noteGenerations.producer, "local"),
        isNotNull(noteGenerations.appliedAtMs),
        isNotNull(noteGenerations.resultContent),
      ),
    )
    .get();

/**
 * The run whose text a view has, when this device knows that text. A text of
 * the server names its run; this device knows the text of a run that it asked
 * for. A text without a run is one that this device wrote.
 */
export const runOfText = (
  viewId: string,
  generationId: string | null,
  database: SyncDatabase = db,
): NoteGeneration | undefined =>
  generationId === null
    ? lastWrittenRun(viewId, database)
    : database
        .select()
        .from(noteGenerations)
        .where(
          and(
            eq(noteGenerations.id, generationId),
            eq(noteGenerations.producer, "cloud"),
            isNotNull(noteGenerations.resultContent),
          ),
        )
        .get();

/** run: the one whose text the view has. No run counts as edited: the safe side. */
export const isEditedText = (
  run: NoteGeneration | undefined,
  content: string,
): boolean => run?.resultContent !== content;

/** The notes that the automatic work looks at: with a recording or a run. */
export function listMeetingNoteIds(): string[] {
  const ids = [
    ...db
      .selectDistinct({ noteId: noteRecordings.noteId })
      .from(noteRecordings)
      .where(visibleOwnerWhere(noteRecordings.accountId))
      .all(),
    ...db
      .selectDistinct({ noteId: noteGenerations.noteId })
      .from(noteGenerations)
      .where(
        and(
          inArray(noteGenerations.state, OPEN_GENERATION_STATES),
          ownedWhere(),
        ),
      )
      .all(),
  ].map(({ noteId }) => noteId);
  return [...new Set(ids)];
}

export function insertNoteGeneration(
  row: Omit<NewNoteGeneration, "createdAtMs">,
): NoteGeneration {
  return db
    .insert(noteGenerations)
    .values({ ...row, createdAtMs: Date.now() })
    .returning()
    .get();
}

/** A write of a run that goes on. False, and no write, when the run ended. */
export function updateOpenGeneration(
  id: string,
  patch: Partial<
    Pick<
      NoteGeneration,
      "state" | "progress" | "partials" | "inputs" | "modelId"
    >
  >,
): boolean {
  const changed = db
    .update(noteGenerations)
    .set(patch)
    .where(openWhere(id))
    .returning({ id: noteGenerations.id })
    .all();
  return changed.length > 0;
}

/** A cloud result that this device has handled: title, and a pull of the view. */
export function markRunHandled(id: string): void {
  db.update(noteGenerations)
    .set({ appliedAtMs: Date.now() })
    .where(eq(noteGenerations.id, id))
    .run();
}

/**
 * Ends an open run. Its recordings count as summarized from now on, so that
 * no automatic run starts for them again. False, and no write, when the run
 * ended before.
 */
export function endGeneration(
  id: string,
  state: GenerationEnd,
  result: Partial<
    Pick<NoteGeneration, "resultContent" | "suggestedTitle" | "errorCode">
  > = {},
): boolean {
  const nowMs = Date.now();
  return db.transaction((tx) => {
    const [ended] = tx
      .update(noteGenerations)
      .set({
        state,
        ...result,
        progress: null,
        ...(state === "done" ? { partials: null, completedAtMs: nowMs } : {}),
      })
      .where(openWhere(id))
      .returning({ inputs: noteGenerations.inputs })
      .all();
    if (!ended) return false;
    const recordingIds = ended.inputs.transcripts.map(
      ({ recordingId }) => recordingId,
    );
    tx.update(noteRecordings)
      .set({ summarizedAtMs: nowMs })
      .where(
        and(
          inArray(noteRecordings.id, recordingIds),
          isNull(noteRecordings.summarizedAtMs),
        ),
      )
      .run();
    return true;
  });
}
