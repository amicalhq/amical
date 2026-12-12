import { and, asc, eq, inArray, isNull, max } from "drizzle-orm";
import { db } from "./index";
import {
  noteGenerations,
  noteRecordings,
  type NewNoteGeneration,
  type NoteGeneration,
} from "./schema";
import { visibleOwnerWhere } from "./settings-sync/notes";
import type { SyncDatabase } from "./settings-sync/types";

export type GenerationProducer = "local" | "cloud";
export type GenerationTrigger = "auto" | "update" | "regenerate" | "language";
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
export type GenerationEnd = "done" | "failed" | "cancelled" | "dismissed";

export const isOpenGeneration = ({ state }: Pick<NoteGeneration, "state">) =>
  OPEN_GENERATION_STATES.includes(state);

// Rows of another owner are kept on the device but never used.
const ownedWhere = () => visibleOwnerWhere(noteGenerations.accountId);
const openWhere = (id: string) =>
  and(
    eq(noteGenerations.id, id),
    inArray(noteGenerations.state, OPEN_GENERATION_STATES),
  );

export function getNoteGeneration(id: string): NoteGeneration | null {
  return (
    db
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
    .orderBy(asc(noteGenerations.requestSeq), asc(noteGenerations.createdAtMs))
    .all();
}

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

/** Writes the row of a new run, after the other runs of its producer. */
export function insertNoteGeneration(
  row: Omit<NewNoteGeneration, "requestSeq" | "createdAtMs">,
): NoteGeneration {
  return db.transaction((tx) => {
    const last = tx
      .select({ seq: max(noteGenerations.requestSeq) })
      .from(noteGenerations)
      .where(
        and(
          eq(noteGenerations.noteId, row.noteId),
          eq(noteGenerations.producer, row.producer),
        ),
      )
      .get();
    return tx
      .insert(noteGenerations)
      .values({
        ...row,
        requestSeq: (last?.seq ?? 0) + 1,
        createdAtMs: Date.now(),
      })
      .returning()
      .get();
  });
}

/** A write of a run that goes on. False, and no write, when the run ended. */
export function updateOpenGeneration(
  id: string,
  patch: Partial<
    Pick<
      NoteGeneration,
      | "state"
      | "step"
      | "progress"
      | "partials"
      | "inputs"
      | "modelId"
      | "attempts"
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

/**
 * Ends an open run. Its recordings count as summarized from now on, so that
 * no automatic run starts for them again. False, and no write, when the run
 * ended before.
 */
export function endGeneration(
  id: string,
  state: GenerationEnd,
  result: GenerationResult = {},
): boolean {
  return db.transaction((tx) => endGenerationIn(tx, id, state, result));
}

type GenerationResult = Partial<
  Pick<
    NoteGeneration,
    | "resultContent"
    | "resultFormat"
    | "suggestedTitle"
    | "resolvedLanguage"
    | "errorCode"
  >
>;

export function endGenerationIn(
  database: SyncDatabase,
  id: string,
  state: GenerationEnd,
  result: GenerationResult = {},
): boolean {
  const nowMs = Date.now();
  const [ended] = database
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
  if (recordingIds.length > 0) {
    database
      .update(noteRecordings)
      .set({ summarizedAtMs: nowMs })
      .where(
        and(
          inArray(noteRecordings.id, recordingIds),
          isNull(noteRecordings.summarizedAtMs),
        ),
      )
      .run();
  }
  return true;
}

/** "Dismiss" on a result that waits for the user. */
export function dismissGenerationResult(id: string): boolean {
  const changed = db
    .update(noteGenerations)
    .set({ state: "dismissed", resultContent: null })
    .where(
      and(
        eq(noteGenerations.id, id),
        eq(noteGenerations.state, "done"),
        isNull(noteGenerations.appliedAtMs),
        ownedWhere(),
      ),
    )
    .returning({ id: noteGenerations.id })
    .all();
  return changed.length > 0;
}
