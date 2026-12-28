import type { RecordingStatus } from "@/hooks/useRecording";
import type { NoteRecordingView } from "@/services/note-recording/recording-view";

/** What the pill shows. */
export type PillState =
  /** The small bar. */
  | "idle"
  /** The pointer is on it, on a computer without note recording. */
  | "hover"
  /** The pointer is on it: Record, Dictate, New note. */
  | "actions"
  /** A dictation; the sign of a note recording stays beside it. */
  | "talking"
  /** The text of a dictation is being written, and no note records. */
  | "writing"
  /** A note records. */
  | "recording"
  /** The pointer is on it: Stop, Pause, the note, Dictate. */
  | "controls"
  /** The rest of a note recording is being saved. */
  | "finishing";

export type DictationState = "idle" | "talking" | "writing";

export function dictationState({
  state,
  stopKind,
}: Pick<RecordingStatus, "state" | "stopKind">): DictationState {
  switch (state) {
    // STARTING is a brief handshake before renderer capture begins; keep the
    // widget expanded and waveform-shaped like the pre-FSM flow.
    case "starting":
    case "recording":
      return "talking";
    // Dismissals show no processing indicator: nothing is being transcribed
    // (stopKind, D7) — the widget collapses as if the session never was.
    case "stopping":
      return stopKind === "dismiss" ? "idle" : "writing";
    default:
      return "idle";
  }
}

export function pillState({
  dictation,
  notePhase,
  noteStarts,
  hovered,
  canRecord,
}: {
  dictation: DictationState;
  notePhase: NoteRecordingView["phase"] | null;
  /** Record was clicked, and nothing records yet. */
  noteStarts: boolean;
  hovered: boolean;
  canRecord: boolean;
}): PillState {
  if (dictation === "talking") return "talking";
  if (notePhase === "finishing") {
    // The next recording does not have to wait.
    return canRecord && (hovered || noteStarts) ? "actions" : "finishing";
  }
  if (notePhase) return hovered ? "controls" : "recording";
  if (dictation === "writing") return "writing";
  if (noteStarts) return "actions";
  if (!hovered) return "idle";
  return canRecord ? "actions" : "hover";
}
