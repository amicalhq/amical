import { and, asc, eq, gt, inArray, max, ne, sql } from "drizzle-orm";
import { db } from "./index";
import {
  noteRecordings,
  noteTranscripts,
  noteTranscriptSegments,
  type NoteTranscript,
  type NoteTranscriptSegment,
} from "./schema";
import type { SyncDatabase } from "./settings-sync/types";

/** The rev of the live text that comes with the upload of a recording. */
export const LIVE_TRANSCRIPT_REV = 0;
/** The rev of the transcript that this device makes of a local recording. */
export const LOCAL_TRANSCRIPT_REV = 1;

export type LocalTranscriptState = "waiting_model" | "running" | "failed";
export type LocalTranscriptOutcome = "ok" | "no_speech" | "too_short";
export type LocalTranscriptError = "model_failed" | "audio_missing";
export type ProcessedMs = NonNullable<NoteTranscript["processedMs"]>;
export type LocalTranscriptSegment = Pick<
  NoteTranscriptSegment,
  "track" | "startMs" | "endMs" | "text" | "language" | "engine"
>;

export type LiveTranscriptSegment = Pick<
  NoteTranscriptSegment,
  "seq" | "track" | "startMs" | "text"
>;

/**
 * Writes one segment of the live text; a segment that comes again replaces
 * the one with its seq. True when this made the transcript row.
 */
export function upsertLiveTranscriptSegment(
  recordingId: string,
  segment: LiveTranscriptSegment,
): boolean {
  const key = { recordingId, rev: LIVE_TRANSCRIPT_REV };
  const { seq, track, startMs, text } = segment;
  return db.transaction((tx) => {
    const updatedAtMs = Date.now();
    const created = tx
      .insert(noteTranscripts)
      .values({ ...key, origin: "cloud_live", state: "running", updatedAtMs })
      .onConflictDoNothing()
      .returning({ rev: noteTranscripts.rev })
      .all();
    if (created.length === 0) {
      tx.update(noteTranscripts)
        .set({ updatedAtMs })
        .where(transcriptWhere(recordingId, LIVE_TRANSCRIPT_REV))
        .run();
    }
    tx.insert(noteTranscriptSegments)
      .values({ ...key, seq, track, startMs, text })
      .onConflictDoUpdate({
        target: [
          noteTranscriptSegments.recordingId,
          noteTranscriptSegments.rev,
          noteTranscriptSegments.seq,
        ],
        set: { track, startMs, text },
      })
      .run();
    return created.length > 0;
  });
}

/** The highest seq of a transcript; 0 when it has no segment. */
export function lastTranscriptSeq(recordingId: string, rev: number): number {
  const row = db
    .select({ seq: max(noteTranscriptSegments.seq) })
    .from(noteTranscriptSegments)
    .where(segmentsWhere(recordingId, rev))
    .get();
  return row?.seq ?? 0;
}

/** Every transcript row of these recordings. */
export function listNoteTranscripts(recordingIds: string[]): NoteTranscript[] {
  if (recordingIds.length === 0) return [];
  return db
    .select()
    .from(noteTranscripts)
    .where(inArray(noteTranscripts.recordingId, recordingIds))
    .all();
}

/**
 * The transcript to show of one recording: the highest final rev, else the
 * one that is being made, else the live text. Without these, the newest row,
 * so that its state (waiting, failed) can show.
 */
export function bestTranscript(rows: NoteTranscript[]): NoteTranscript | null {
  const newestFirst = [...rows].sort((a, b) => b.rev - a.rev);
  return (
    newestFirst.find(({ state }) => state === "final") ??
    newestFirst.find(({ state }) => state === "running") ??
    newestFirst.find(({ rev }) => rev === LIVE_TRANSCRIPT_REV) ??
    newestFirst[0] ??
    null
  );
}

/** A page of segments in seq order. */
export function listTranscriptSegments(
  recordingId: string,
  rev: number,
  { afterSeq, limit }: { afterSeq: number; limit: number },
): NoteTranscriptSegment[] {
  return db
    .select()
    .from(noteTranscriptSegments)
    .where(
      and(
        segmentsWhere(recordingId, rev),
        gt(noteTranscriptSegments.seq, afterSeq),
      ),
    )
    .orderBy(asc(noteTranscriptSegments.seq))
    .limit(limit)
    .all();
}

export function getLocalTranscript(recordingId: string): NoteTranscript | null {
  return (
    db
      .select()
      .from(noteTranscripts)
      .where(transcriptWhere(recordingId, LOCAL_TRANSCRIPT_REV))
      .get() ?? null
  );
}

/** The row of a local transcript that is going to be made. */
export function insertLocalTranscript(recordingId: string): void {
  db.insert(noteTranscripts)
    .values({
      recordingId,
      rev: LOCAL_TRANSCRIPT_REV,
      origin: "local",
      state: "running",
      updatedAtMs: Date.now(),
    })
    .run();
}

/** A final transcript does not change. False when no row changed. */
export function setLocalTranscriptState(
  recordingId: string,
  state: LocalTranscriptState,
  errorCode: LocalTranscriptError | null = null,
): boolean {
  const changed = db
    .update(noteTranscripts)
    .set({ state, errorCode, updatedAtMs: Date.now() })
    .where(
      and(
        transcriptWhere(recordingId, LOCAL_TRANSCRIPT_REV),
        ne(noteTranscripts.state, "final"),
        ne(noteTranscripts.state, state),
      ),
    )
    .returning({ rev: noteTranscripts.rev })
    .all();
  return changed.length > 0;
}

/**
 * One step of a local transcript: the audio that is done, with the text of
 * the window if it has text. False, and nothing written, when the transcript
 * is not being made any more (deleted, or failed meanwhile).
 */
export function saveLocalTranscriptStep(
  recordingId: string,
  processedMs: ProcessedMs,
  segment: LocalTranscriptSegment | null,
): boolean {
  const key = { recordingId, rev: LOCAL_TRANSCRIPT_REV };
  return db.transaction((tx) => {
    const where = transcriptWhere(recordingId, LOCAL_TRANSCRIPT_REV);
    const row = tx
      .select({
        state: noteTranscripts.state,
        engines: noteTranscripts.engines,
      })
      .from(noteTranscripts)
      .where(where)
      .get();
    if (row?.state !== "running") return false;
    // The models in the order of their first use.
    const engines = row.engines ?? [];
    const engine = segment?.engine;
    if (engine && !engines.includes(engine)) engines.push(engine);
    tx.update(noteTranscripts)
      .set({ processedMs, engines, updatedAtMs: Date.now() })
      .where(where)
      .run();
    if (segment) {
      const last = tx
        .select({ seq: max(noteTranscriptSegments.seq) })
        .from(noteTranscriptSegments)
        .where(segmentsWhere(recordingId, LOCAL_TRANSCRIPT_REV))
        .get();
      tx.insert(noteTranscriptSegments)
        .values({ ...key, seq: (last?.seq ?? 0) + 1, ...segment })
        .run();
    }
    return true;
  });
}

/** The time with text of a local transcript, per language of the text. */
export function localTranscriptSpeech(
  recordingId: string,
): { language: string | null; ms: number }[] {
  return db
    .select({
      language: noteTranscriptSegments.language,
      ms: sql<number>`sum(${noteTranscriptSegments.endMs} - ${noteTranscriptSegments.startMs})`,
    })
    .from(noteTranscriptSegments)
    .where(segmentsWhere(recordingId, LOCAL_TRANSCRIPT_REV))
    .groupBy(noteTranscriptSegments.language)
    .all();
}

/**
 * Ends a local transcript, and gives the audio of its recording the date
 * after which it is deleted. False when the transcript is not being made.
 */
export function finishLocalTranscript(
  recordingId: string,
  result: { outcome: LocalTranscriptOutcome; language: string | null },
  audioDeleteAfterMs: number,
): boolean {
  return db.transaction((tx) => {
    const updated = tx
      .update(noteTranscripts)
      .set({ state: "final", ...result, updatedAtMs: Date.now() })
      .where(
        and(
          transcriptWhere(recordingId, LOCAL_TRANSCRIPT_REV),
          eq(noteTranscripts.state, "running"),
        ),
      )
      .returning({ rev: noteTranscripts.rev })
      .all();
    if (updated.length === 0) return false;
    tx.update(noteRecordings)
      .set({ audioDeleteAfterMs })
      .where(eq(noteRecordings.id, recordingId))
      .run();
    return true;
  });
}

/** The audio is gone: a local transcript that is not final cannot be made. */
export function failLocalTranscriptWithoutAudio(
  database: SyncDatabase,
  recordingId: string,
): void {
  database
    .update(noteTranscripts)
    .set({
      state: "failed",
      errorCode: "audio_missing" satisfies LocalTranscriptError,
      updatedAtMs: Date.now(),
    })
    .where(
      and(
        transcriptWhere(recordingId, LOCAL_TRANSCRIPT_REV),
        eq(noteTranscripts.origin, "local"),
        ne(noteTranscripts.state, "final"),
      ),
    )
    .run();
}

/** With the rows of the recordings: a transcript has no other owner. */
export function deleteTranscriptsOfRecordings(
  database: SyncDatabase,
  recordingIds: string[],
): void {
  if (recordingIds.length === 0) return;
  database
    .delete(noteTranscriptSegments)
    .where(inArray(noteTranscriptSegments.recordingId, recordingIds))
    .run();
  database
    .delete(noteTranscripts)
    .where(inArray(noteTranscripts.recordingId, recordingIds))
    .run();
}

const transcriptWhere = (recordingId: string, rev: number) =>
  and(
    eq(noteTranscripts.recordingId, recordingId),
    eq(noteTranscripts.rev, rev),
  );

const segmentsWhere = (recordingId: string, rev: number) =>
  and(
    eq(noteTranscriptSegments.recordingId, recordingId),
    eq(noteTranscriptSegments.rev, rev),
  );
