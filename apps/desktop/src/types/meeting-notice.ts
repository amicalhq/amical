import type { RecordingNotice } from "../services/note-recording/recording-notices";

/** A message about a recording or its summary, for the widget. */
export type MeetingNotice = { id: string; noteId: string } & (
  | Exclude<RecordingNotice, { kind: "time_left" }>
  | { kind: "summary_ready" | "summary_failed"; noteTitle: string }
);
