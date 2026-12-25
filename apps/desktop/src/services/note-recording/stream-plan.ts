import type { RecordingFiles } from "./recording-files";
import { PCM_BYTES_PER_MS, type NoteTrack } from "./types";
import type {
  NoteEvent,
  RecordingStatus,
  StreamOpened,
  StreamProgress,
} from "./wire";

// A batch is at most 1 s and at most 16 KiB; the encoded batch stays below the
// byte limit too.
const MAX_BATCH_MS = 1000;
const MAX_BATCH_BYTES = 16 * 1024;
const BATCH_OVERHEAD_BYTES = 32;
const CHUNK_OVERHEAD_BYTES = 4;
// The server finishes a line of text after up to 20 s of speech, so its text can
// be this far behind without a gap.
const MIN_TEXT_GAP_MS = 30_000;

export interface StreamPlanTimings {
  /** Sent audio without progress for this long: the stream is dead. */
  deadMs: number;
  /** Wait for WindowStored after the last packet was received; doubles. */
  receiptWaitMs: number;
  receiptWaitMaxMs: number;
}

export type StreamAction =
  | { kind: "idle" }
  | { kind: "end"; endSeq: number }
  | { kind: "halfClose" }
  | {
      kind: "audio";
      track: NoteTrack;
      firstSeq: number;
      count: number;
      backfill: boolean;
    };

type AudioAction = Extract<StreamAction, { kind: "audio" }>;

interface LiveTrack {
  start: number;
  sent: number;
  received: number;
  /** The next window that live audio of this stream completes. */
  nextWindow: number;
}

/** A window that was sent and is not stored yet. */
interface Receipt {
  /** Backfill bytes sent when its last packet was sent. */
  sentAtBytes: number;
  /** When its last packet was received. */
  receivedAt: number | null;
  /** How often the wait for WindowStored ran out. */
  attempt: number;
}

interface TrackPlan {
  track: NoteTrack;
  stored: Set<number>;
  live: LiveTrack | null;
  /** The next window that no live audio of this stream covers. */
  nextWindow: number;
  receipts: Map<number, Receipt>;
}

interface BackfillWindow {
  plan: TrackPlan;
  window: number;
  next: number;
  attempt: number;
}

/**
 * What one stream sends next, from StreamOpened until the half-close. It holds
 * positions only; the caller reads the audio from the files, sends it, and then
 * calls sent(). Live audio goes first, then CaptureEnd, then backfill.
 */
export class StreamPlan {
  readonly packetMs: number;
  readonly packetBytes: number;
  readonly windowPackets: number;

  private readonly tracks: TrackPlan[];
  private readonly maxBatchPackets: number;
  private readonly serverEndSeq: number | null;
  /** The server takes no audio from here on. */
  private readonly maxEndSeq: number;
  /** The server has the end, or CaptureEnd was sent on this stream. */
  private endSent: boolean;
  private endSaved: boolean;

  /** The audio before this stream that gets no live text; null = none. */
  readonly textGap: { fromMs: number; toMs: number } | null;

  private current: BackfillWindow | null = null;
  private backfillSent = 0;
  private backfillReceived = 0;
  /** Since when sent audio waits without progress. */
  private waitingSince: number | null = null;

  constructor(
    status: RecordingStatus,
    { liveCatchupMs, maxEndSeq }: Omit<StreamOpened, "status">,
    private readonly files: RecordingFiles,
    private readonly timings: StreamPlanTimings,
  ) {
    this.packetMs = status.packetMs;
    this.packetBytes = status.packetMs * PCM_BYTES_PER_MS;
    this.windowPackets = status.windowPackets;
    this.maxBatchPackets = Math.max(
      1,
      Math.min(
        Math.floor(MAX_BATCH_MS / this.packetMs),
        Math.floor(
          (MAX_BATCH_BYTES - BATCH_OVERHEAD_BYTES) /
            (this.packetBytes + CHUNK_OVERHEAD_BYTES),
        ),
      ),
    );
    this.serverEndSeq = status.endSeq;
    this.maxEndSeq = maxEndSeq;
    this.endSent = status.endSeq !== null;
    this.endSaved = this.endSent;

    const { tracks } = files.spec;
    // A stream that is opened after capture ended has no live audio.
    const hasLive = files.captureEndBytes === null;
    const oldestLive =
      Math.max(...tracks.map((track) => this.captured(track))) -
      Math.floor(liveCatchupMs / this.packetMs);

    this.tracks = tracks.map((track) => {
      const server = status.tracks.find((entry) => entry.track === track);
      const start = Math.max(server?.transcribedUntilSeq ?? 0, oldestLive, 0);
      return {
        track,
        stored: new Set(
          (server?.storedWindows ?? []).flatMap(({ firstIndex, count }) =>
            Array.from({ length: count }, (_, index) => firstIndex + index),
          ),
        ),
        live: hasLive
          ? {
              start,
              sent: start,
              received: start,
              nextWindow: Math.ceil(start / this.windowPackets),
            }
          : null,
        nextWindow: 0,
        receipts: new Map(),
      };
    });

    // Live text goes on at the start of the live audio, or has ended. Only audio
    // without text on every track counts: the server moves the position of a
    // silent track rarely.
    const from = Math.max(
      ...tracks.map(
        (track) =>
          status.tracks.find((entry) => entry.track === track)
            ?.transcribedUntilSeq ?? 0,
      ),
    );
    const to = Math.min(
      ...this.tracks.map(
        ({ track, live }) =>
          live?.start ?? Math.min(this.captured(track), maxEndSeq),
      ),
    );
    // The capture ended before the first stream: nothing was ever live.
    const neverLive = !hasLive && files.negotiated === null;
    const gapMs = (to - from) * this.packetMs;
    this.textGap =
      gapMs >= MIN_TEXT_GAP_MS || (neverLive && gapMs > 0)
        ? { fromMs: from * this.packetMs, toMs: to * this.packetMs }
        : null;
  }

  onEvent(event: NoteEvent, now: number): void {
    if (event.progress) this.onProgress(event.progress, now);
    if (event.windowStored) {
      const { track, windowIndex } = event.windowStored;
      const plan = this.trackPlan(track);
      plan?.stored.add(windowIndex);
      plan?.receipts.delete(windowIndex);
      if (this.current?.plan === plan && this.current?.window === windowIndex) {
        this.current = null;
      }
    }
    if (event.ended) this.endSaved = true;
  }

  /** backfillRoom: bytes of backfill that may be sent now. */
  next(now: number, backfillRoom: number): StreamAction {
    const live = this.nextLive();
    if (live) return live;

    // Here all captured live audio is sent.
    const { endSeq } = this;
    if (endSeq !== null && !this.endSent) return { kind: "end", endSeq };

    const backfill = this.nextBackfill(now, backfillRoom);
    if (backfill) return backfill;
    if (this.endSaved && endSeq !== null && this.allStored(endSeq)) {
      return { kind: "halfClose" };
    }
    return { kind: "idle" };
  }

  /** The action of next() was written to the stream. */
  sent(action: AudioAction | { kind: "end"; endSeq: number }, now: number) {
    if (action.kind === "end") {
      this.endSent = true;
      // The short last window can be received already.
      this.noteReceivedWindows(now);
      return;
    }
    if (!this.hasUnreceivedAudio) this.waitingSince = now;
    const end = action.firstSeq + action.count;
    if (!action.backfill) {
      this.trackPlan(action.track)!.live!.sent = end;
      return;
    }
    const current = this.current!;
    current.next = end;
    this.backfillSent += action.count * this.packetBytes;
    if (end === this.windowEnd(current.window)) {
      current.plan.receipts.set(current.window, {
        sentAtBytes: this.backfillSent,
        receivedAt: null,
        attempt: current.attempt,
      });
      this.current = null;
    }
  }

  /** Sent audio has waited too long and nothing in StreamProgress moved. */
  isStalled(now: number): boolean {
    return (
      this.waitingSince !== null &&
      now - this.waitingSince >= this.timings.deadMs
    );
  }

  get backfillInFlight(): number {
    return this.backfillSent - this.backfillReceived;
  }

  /** The end of the live audio that the server received; null without live. */
  get liveReceivedMs(): number | null {
    const received = this.tracks.flatMap(({ live }) =>
      live ? [live.received] : [],
    );
    return received.length > 0 ? Math.min(...received) * this.packetMs : null;
  }

  snapshot() {
    return {
      packetMs: this.packetMs,
      windowPackets: this.windowPackets,
      endSent: this.endSent,
      endSaved: this.endSaved,
      backfillSent: this.backfillSent,
      backfillReceived: this.backfillReceived,
      tracks: this.tracks.map(({ track, live, stored }) => ({
        track,
        live: live && {
          start: live.start,
          sent: live.sent,
          received: live.received,
        },
        windowsStored: stored.size,
      })),
    };
  }

  /** Complete packets in the track file. */
  private captured(track: NoteTrack): number {
    return Math.floor(this.files.capturedBytes(track) / this.packetBytes);
  }

  /**
   * Packets per track; null while capture runs. Captured audio after maxEndSeq
   * is not sent. The first end_seq that the server got is final.
   */
  private get endSeq(): number | null {
    const { captureEndBytes } = this.files;
    return (
      this.serverEndSeq ??
      (captureEndBytes === null
        ? null
        : Math.min(captureEndBytes / this.packetBytes, this.maxEndSeq))
    );
  }

  private windowEnd(window: number): number {
    return Math.min((window + 1) * this.windowPackets, this.endSeq ?? Infinity);
  }

  private get hasUnreceivedAudio(): boolean {
    return (
      this.backfillInFlight > 0 ||
      this.tracks.some(({ live }) => live && live.sent > live.received)
    );
  }

  private trackPlan(track: NoteTrack): TrackPlan | undefined {
    return this.tracks.find((plan) => plan.track === track);
  }

  private onProgress(progress: StreamProgress, now: number): void {
    let moved = false;
    for (const { track, receivedUntilSeq } of progress.live) {
      const live = this.trackPlan(track)?.live;
      if (live && receivedUntilSeq > live.received) {
        live.received = receivedUntilSeq;
        moved = true;
      }
    }
    if (progress.backfillReceivedBytes > this.backfillReceived) {
      this.backfillReceived = progress.backfillReceivedBytes;
      moved = true;
    }
    if (!moved) return;
    this.waitingSince = this.hasUnreceivedAudio ? now : null;
    this.noteReceivedWindows(now);
  }

  /** Starts the wait for WindowStored of windows that are fully received. */
  private noteReceivedWindows(now: number): void {
    for (const { live, receipts, stored } of this.tracks) {
      for (const receipt of receipts.values()) {
        if (receipt.sentAtBytes <= this.backfillReceived) {
          receipt.receivedAt ??= now;
        }
      }
      if (!live) continue;
      while (this.liveWindowReceived(live)) {
        if (!stored.has(live.nextWindow)) {
          receipts.set(live.nextWindow, {
            sentAtBytes: 0,
            receivedAt: now,
            attempt: 0,
          });
        }
        live.nextWindow += 1;
      }
    }
  }

  private liveWindowReceived({ nextWindow, received }: LiveTrack): boolean {
    const end = this.windowEnd(nextWindow);
    return nextWindow * this.windowPackets < end && received >= end;
  }

  private nextLive(): AudioAction | null {
    // Time order: the track that is behind goes first, and no track is ahead of
    // what the other one has in its file.
    const limit = Math.min(
      this.maxEndSeq,
      ...this.tracks.map(({ track }) => this.captured(track)),
    );
    const [first] = this.tracks
      .flatMap(({ track, live }) => (live ? [{ track, live }] : []))
      .sort((a, b) => a.live.sent - b.live.sent);
    if (!first || first.live.sent >= limit) return null;
    return {
      kind: "audio",
      track: first.track,
      firstSeq: first.live.sent,
      count: Math.min(limit - first.live.sent, this.maxBatchPackets),
      backfill: false,
    };
  }

  private nextBackfill(now: number, room: number): AudioAction | null {
    if (room <= 0) return null;
    this.current ??= this.selectWindow(now);
    if (!this.current) return null;
    const { plan, window, next } = this.current;
    const count = Math.min(this.windowEnd(window) - next, this.maxBatchPackets);
    if (count * this.packetBytes > room) return null;
    return {
      kind: "audio",
      track: plan.track,
      firstSeq: next,
      count,
      backfill: true,
    };
  }

  /** The oldest complete window that live audio does not give to the server. */
  private selectWindow(now: number): BackfillWindow | null {
    let selected: BackfillWindow | null = null;
    for (const plan of this.tracks) {
      const window = this.oldestWindow(plan, now);
      if (window === null || (selected && selected.window <= window)) continue;
      const receipt = plan.receipts.get(window);
      selected = {
        plan,
        window,
        next: window * this.windowPackets,
        attempt: receipt ? receipt.attempt + 1 : 0,
      };
    }
    if (selected) {
      const { plan, window } = selected;
      if (!plan.receipts.delete(window)) plan.nextWindow = window + 1;
    }
    return selected;
  }

  private oldestWindow(plan: TrackPlan, now: number): number | null {
    const windows: number[] = [];
    // Live audio covers the windows from its start on.
    const uncovered = Math.ceil(
      (plan.live?.start ?? this.endSeq!) / this.windowPackets,
    );
    while (plan.nextWindow < uncovered && plan.stored.has(plan.nextWindow)) {
      plan.nextWindow += 1;
    }
    if (plan.nextWindow < uncovered && this.isComplete(plan, plan.nextWindow)) {
      windows.push(plan.nextWindow);
    }
    for (const [window, { receivedAt, attempt }] of plan.receipts) {
      const wait = Math.min(
        this.timings.receiptWaitMs * 2 ** attempt,
        this.timings.receiptWaitMaxMs,
      );
      if (receivedAt !== null && now - receivedAt >= wait) windows.push(window);
    }
    return windows.length > 0 ? Math.min(...windows) : null;
  }

  /** The short last window is complete when capture ended. */
  private isComplete(plan: TrackPlan, window: number): boolean {
    const end = this.windowEnd(window);
    return (
      window * this.windowPackets < end &&
      end <= Math.min(this.captured(plan.track), this.maxEndSeq)
    );
  }

  private allStored(endSeq: number): boolean {
    const total = Math.ceil(endSeq / this.windowPackets);
    return this.tracks.every(({ stored }) => {
      if (stored.size < total) return false;
      for (let window = 0; window < total; window++) {
        if (!stored.has(window)) return false;
      }
      return true;
    });
  }
}
