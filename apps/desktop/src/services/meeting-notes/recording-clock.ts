/** What the clock time of a place in a recording needs of the recording. */
export interface RecordingClock {
  startedAtMs: number;
  /** atMs = where on the recording timeline, pausedMs = how long. */
  pauses: { atMs: number; pausedMs: number }[];
}

/** The time of day of a place on the recording timeline. */
export function clockMs(
  { startedAtMs, pauses }: RecordingClock,
  positionMs: number,
): number {
  // A pause is not on the timeline, so what comes after it was later.
  const pausedMs = pauses
    .filter(({ atMs }) => atMs <= positionMs)
    .reduce((sum, pause) => sum + pause.pausedMs, 0);
  return startedAtMs + positionMs + pausedMs;
}
