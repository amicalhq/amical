import { and, asc, eq, gt, inArray, max } from "drizzle-orm";
import { db } from "./index";
import {
  noteTranscripts,
  noteTranscriptSegments,
  type NoteTranscript,
  type NoteTranscriptSegment,
} from "./schema";
import type { SyncDatabase } from "./settings-sync/types";

/** The rev of the live text that comes with the upload of a recording. */
export const LIVE_TRANSCRIPT_REV = 0;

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
