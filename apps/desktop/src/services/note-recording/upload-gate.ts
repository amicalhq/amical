const RECORDING_LIMIT_BYTES = 32 * 1024;
const IDLE_LIMIT_BYTES = 256 * 1024;
const MAX_LIVE_WAIT_MS = 5000;

/**
 * Paces backfill for the whole app: while it records, backfill of any recording
 * must not slow the live audio.
 */
export class UploadGate {
  /** Set while the app records: age of the oldest live audio not received. */
  private liveWaitMs: (() => number) | null = null;
  private readonly inFlight = new Map<string, number>();

  setRecording(liveWaitMs: (() => number) | null): void {
    this.liveWaitMs = liveWaitMs;
  }

  /** Backfill bytes of one stream that are sent and not yet received. */
  setInFlight(recordingId: string, bytes: number): void {
    if (bytes === 0) this.inFlight.delete(recordingId);
    else this.inFlight.set(recordingId, bytes);
  }

  /** Backfill bytes that may be sent now. */
  room(): number {
    if (this.liveWaitMs && this.liveWaitMs() > MAX_LIVE_WAIT_MS) return 0;
    let room = this.liveWaitMs ? RECORDING_LIMIT_BYTES : IDLE_LIMIT_BYTES;
    for (const bytes of this.inFlight.values()) room -= bytes;
    return room;
  }
}
