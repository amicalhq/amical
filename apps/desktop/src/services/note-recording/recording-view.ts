import type { RecordingProcessing } from "../../db/note-recordings";
import type { NoteUploadStatus } from "./note-upload";
import type { CaptureStatus } from "./recorder";
import {
  isCorrectableProblem,
  type RecordingNotice,
} from "./recording-notices";
import type { NoteTrack } from "./types";
import type { TranscriptPartial, TranscriptSegment } from "./wire";

// Lines of live text; the page has the saved ones before them.
const VIEW_SEGMENTS = 8;
/** How often a window reads the view. */
export const VIEW_POLL_MS = 200;

/** What the widget and the note show of a recording that runs. */
export interface NoteRecordingView {
  recordingId: string;
  noteId: string;
  /** A local recording is not sent, so it never has live text. */
  processing: RecordingProcessing;
  /** finishing: capture has ended and the rest of the audio is being sent. */
  phase: "recording" | "paused" | "restarting" | "finishing";
  /** Recorded time; pauses do not count. */
  elapsedMs: number;
  /** The recorded time until the note is full; null while that is far. */
  timeLeftMs: number | null;
  /** Audio that is missing now, also after the user closed its notice. */
  problem: "no_system_audio" | "silent_microphone" | null;
  tracks: { track: NoteTrack; level: number }[];
  /** False while no live text can come. Capture does not depend on it. */
  live: boolean;
  /** The note cannot reach the server, so the recording stays on the device. */
  noteCannotSync: boolean;
  segments: TranscriptSegment[];
  partials: TranscriptPartial[];
}

/** Null when the recording has nothing more to show. */
export function noteRecordingView(
  {
    recordingId,
    noteId,
    processing,
  }: Pick<NoteRecordingView, "recordingId" | "noteId" | "processing">,
  capture: CaptureStatus | null,
  upload: NoteUploadStatus | null,
  notices: RecordingNotice[] = [],
): NoteRecordingView | null {
  const active = capture && capture.state !== "stopped" ? capture : null;
  const sending =
    upload?.state === "waiting for the note" ||
    upload?.state === "waiting to open" ||
    upload?.state === "opening" ||
    upload?.state === "open";
  if (!active && !sending) return null;
  const tracks = active?.tracks ?? [];
  return {
    recordingId,
    noteId,
    processing,
    phase: !active
      ? "finishing"
      : active.state === "paused" || active.state === "restarting"
        ? active.state
        : "recording",
    elapsedMs: Math.max(0, ...tracks.map(({ capturedMs }) => capturedMs)),
    timeLeftMs:
      active && notices.some(({ kind }) => kind === "time_left")
        ? active.leftMs
        : null,
    problem: (active && notices.find(isCorrectableProblem)?.kind) ?? null,
    tracks: tracks.map(({ track, level }) => ({ track, level })),
    live: upload?.state === "open",
    noteCannotSync: upload?.state === "note cannot sync",
    segments: upload?.segments.slice(-VIEW_SEGMENTS) ?? [],
    partials: upload?.partials ?? [],
  };
}
