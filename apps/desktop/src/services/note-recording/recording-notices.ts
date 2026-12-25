/** What the note page says about the recording of a note, above its tabs. */
export type RecordingNotice =
  /** The recording has only the microphone; for all of its time. */
  | {
      kind: "no_system_audio";
      /** False on a macOS version that cannot record other apps. */
      supported: boolean;
    }
  | { kind: "silent_microphone" }
  /** The note is almost full; leftMs of the view counts down. */
  | { kind: "time_left" }
  /** The recording ended on its own. Its audio until then is on the disk. */
  | { kind: "stopped"; reason: StopReason };

export type StopReason = "disk_full" | "write_failed";

/** Where the upload of a recording is that the server does not have yet. */
export type RecordingUpload =
  | "sending"
  /** No connection to the server; the app tries again by itself. */
  | "waiting"
  /** The user who made the recording is not signed in. */
  | "sign_in"
  /** The server does not take it. */
  | "refused";

/** The parts of a note's recordings that are not in the database. */
export interface NoteRecordingState {
  notices: RecordingNotice[];
  /** By recording id. */
  uploads: Record<string, RecordingUpload>;
}
