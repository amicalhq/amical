import type { RecordingNotice } from "../services/note-recording/recording-notices";

/** A message about a recording or its summary, for the widget. */
export type MeetingNotice = { id: string; noteId: string } & (
  | RecordingNotice
  | { kind: "summary_ready" | "summary_failed"; noteTitle: string }
);
