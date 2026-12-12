import { EventEmitter } from "node:events";
import { Effect, Layer, Scope } from "effect";
import { getNoteRecording, listNoteRecordings } from "../../db/note-recordings";
import {
  bestTranscript,
  lastTranscriptSeq,
  listNoteTranscripts,
  listTranscriptSegments,
  LIVE_TRANSCRIPT_REV,
  upsertLiveTranscriptSegment,
} from "../../db/note-transcripts";
import type {
  NoteRecording,
  NoteTranscript,
  NoteTranscriptSegment,
} from "../../db/schema";
import { logger } from "../../main/logger";
import { up } from "../../main/runtime/layer-helpers";
import { AppScopeTag, NoteTranscriptStoreTag } from "../../main/runtime/tags";
import type { TranscriptSegment } from "../note-recording/wire";

// A long recording gives many segments; listeners get one event in this time.
const SEGMENT_EVENT_MS = 1000;

export interface NoteTranscriptChanged {
  noteId: string;
  recordingId: string;
  /** segments: more text. state: the transcript to show, or its state, changed. */
  kind: "segments" | "state";
}

interface NoteTranscriptStoreEvents {
  changed: [NoteTranscriptChanged];
}

/** One recording of a note with the transcript to show; null = none yet. */
export interface NoteRecordingTranscript {
  recording: Pick<
    NoteRecording,
    "id" | "processing" | "startedAtMs" | "durationMs" | "tracks" | "audioState"
  >;
  transcript:
    | (Pick<
        NoteTranscript,
        "rev" | "origin" | "state" | "outcome" | "language" | "errorCode"
      > & {
        /** The highest seq; 0 = no text yet. */
        lastSeq: number;
      })
    | null;
}

/** What the note page shows of a meeting note. No recordings = a plain note. */
export interface MeetingNoteState {
  noteId: string;
  recordings: NoteRecordingTranscript[];
}

/**
 * The transcripts of meeting recordings on this device. The live text of an
 * upload is written here; the Transcript tab reads here.
 */
export class NoteTranscriptStore extends EventEmitter<NoteTranscriptStoreEvents> {
  /** Recordings with a segment event in the last interval. */
  private readonly throttled = new Map<
    string,
    { timer: ReturnType<typeof setInterval>; pending: boolean }
  >();

  static readonly Live: Layer.Layer<
    NoteTranscriptStoreTag,
    never,
    AppScopeTag
  > = Layer.effect(
    NoteTranscriptStoreTag,
    Effect.gen(function* () {
      const appScope = yield* AppScopeTag;
      const store = new NoteTranscriptStore();
      yield* Scope.addFinalizer(
        appScope,
        Effect.sync(() => store.close()),
      );
      logger.main.info("Note transcript store initialized");
      up("noteTranscriptStore");
      return store;
    }),
  );

  /** The recordings of a note, oldest first. */
  forNote(noteId: string): NoteRecordingTranscript[] {
    const recordings = listNoteRecordings(noteId);
    const transcripts = listNoteTranscripts(recordings.map(({ id }) => id));
    return recordings.map(
      ({ id, processing, startedAtMs, durationMs, tracks, audioState }) => ({
        recording: {
          id,
          processing,
          startedAtMs,
          durationMs,
          tracks,
          audioState,
        },
        transcript: shownTranscript(
          bestTranscript(
            transcripts.filter(({ recordingId }) => recordingId === id),
          ),
        ),
      }),
    );
  }

  /** A page of one transcript, in seq order. */
  segments(
    recordingId: string,
    rev: number,
    page: { afterSeq: number; limit: number },
  ): NoteTranscriptSegment[] {
    if (!getNoteRecording(recordingId)) return [];
    return listTranscriptSegments(recordingId, rev, page);
  }

  /** The position that an upload stream continues the live text from. */
  lastLiveSeq(recordingId: string): number {
    return lastTranscriptSeq(recordingId, LIVE_TRANSCRIPT_REV);
  }

  /** Live text of an upload stream. Dropped when the recording has no row. */
  writeLiveSegment(recordingId: string, segment: TranscriptSegment): void {
    const recording = getNoteRecording(recordingId);
    if (!recording) return;
    const { transcriptSeq: seq, track, startMs, text } = segment;
    const created = upsertLiveTranscriptSegment(recordingId, {
      seq,
      track,
      startMs,
      text,
    });
    const { noteId } = recording;
    if (created) this.emit("changed", { noteId, recordingId, kind: "state" });
    this.emitSegments({ noteId, recordingId, kind: "segments" });
  }

  close(): void {
    for (const { timer } of this.throttled.values()) clearInterval(timer);
    this.throttled.clear();
  }

  /** At once, then at most one event per interval while text comes. */
  private emitSegments(change: NoteTranscriptChanged): void {
    const { recordingId } = change;
    const waiting = this.throttled.get(recordingId);
    if (waiting) {
      waiting.pending = true;
      return;
    }
    this.emit("changed", change);
    const entry = {
      pending: false,
      timer: setInterval(() => {
        if (!entry.pending) {
          clearInterval(entry.timer);
          this.throttled.delete(recordingId);
          return;
        }
        entry.pending = false;
        this.emit("changed", change);
      }, SEGMENT_EVENT_MS),
    };
    this.throttled.set(recordingId, entry);
  }
}

function shownTranscript(
  best: NoteTranscript | null,
): NoteRecordingTranscript["transcript"] {
  if (!best) return null;
  const { recordingId, rev, origin, state, outcome, language, errorCode } =
    best;
  return {
    rev,
    origin,
    state,
    outcome,
    language,
    errorCode,
    lastSeq: lastTranscriptSeq(recordingId, rev),
  };
}
