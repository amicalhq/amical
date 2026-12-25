export type NoteTrack = "mic" | "system";

/** The helper's capture mode: "dual" gives both tracks, echo cancelled. */
export type CaptureMode = "mic" | "dual";

export const tracksForMode = (mode: CaptureMode): NoteTrack[] =>
  mode === "dual" ? ["mic", "system"] : ["mic"];

// 16 kHz mono PCM16, the format of the track files.
export const PCM_BYTES_PER_MS = 32;

/**
 * Every packet duration of the contract divides this, so a track with this
 * granularity has a whole number of packets before a duration is negotiated.
 */
export const PCM_ALIGNMENT_MS = 480;

/**
 * The most audio of all recordings of a note together: a note is one meeting.
 * The server allows a little more.
 */
export const MAX_NOTE_RECORDING_MS = 4 * 60 * 60 * 1000;

export const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);
