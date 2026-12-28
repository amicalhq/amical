import { Deferred, Effect, Fiber } from "effect";
import { logger } from "../../main/logger";
import { CaptureFailed, type OpenCapture } from "./capture-process";
import type { AudioFrame, SystemAudioState } from "./packet-protocol";
import type { RecordingFiles } from "./recording-files";
import type { RecordingNotice, StopReason } from "./recording-notices";
import { RecordingTimeline } from "./timeline";
import {
  errorMessage,
  isDiskFull,
  tracksForMode,
  type CaptureMode,
  type NoteTrack,
} from "./types";

const TICK_MS = 100;
const ANCHOR_TIMEOUT_MS = 10_000;
const RESTART_DELAY_MS = 1000;
/** The user hears of a microphone that recorded this long without any sound. */
const SILENT_MICROPHONE_MS = 2 * 60_000;
/** -70 dBFS: less than the noise of a microphone that works. */
const SILENT_PEAK = 10 ** (-70 / 20);
/** The user hears that the note is almost full this long before the end. */
const TIME_LEFT_MS = 15 * 60_000;

export type CaptureState =
  | "starting"
  | "recording"
  | "restarting"
  | "paused"
  | "stopped";

export interface CaptureStatus {
  state: CaptureState;
  error: string | null;
  tracks: { track: NoteTrack; level: number; capturedMs: number }[];
}

export interface NoteRecorderOptions {
  mode: CaptureMode;
  /** The most audio on the timeline; capture ends there. */
  maxMs: number;
  openCapture: OpenCapture;
  /** Makes the files when the first capture session gives audio time 0. */
  createFiles: (startedAtUnixMs: number) => RecordingFiles;
  /** notices() gives another answer now. */
  onNotices: () => void;
  restartDelayMs?: number;
  silentMicrophoneMs?: number;
}

/**
 * Records one note: runs the capture helper, restarts it when it fails, and
 * writes its audio to the files. After stop() the files are padded and have
 * their capture end.
 */
export class NoteRecorder {
  private state: CaptureState = "starting";
  private error: string | null = null;
  /** Why the capture could not write its files. */
  private writeError: unknown = null;
  /** It gave sound once, so it works. A later silence is most likely a mute. */
  private microphoneHeard = false;
  private silentMicrophone = false;
  private almostFull = false;
  private systemAudio: SystemAudioState = "ok";
  private desired: "recording" | "paused" | "stopped" = "recording";
  private desiredChanged = Deferred.makeUnsafe<void>();
  private timeline: RecordingTimeline | null = null;
  private files: RecordingFiles | null = null;
  private readonly started = Deferred.makeUnsafe<
    RecordingFiles,
    CaptureFailed
  >();
  private readonly tracks: NoteTrack[];
  private readonly levels = new Map<NoteTrack, number>();
  private readonly peaks = new Map<NoteTrack, number>();
  private readonly pending = new Map<NoteTrack, Uint8Array[]>();
  private fiber: Fiber.Fiber<void> | null = null;
  /** The pause that runs: its place on the timeline and when it started. */
  private openPause: { atMs: number; startedAt: number } | null = null;

  constructor(private readonly options: NoteRecorderOptions) {
    this.tracks = tracksForMode(options.mode);
  }

  get recordingId(): string | null {
    return this.files?.recordingId ?? null;
  }

  /** Resolves when audio is being recorded; fails when capture cannot start. */
  start(): Effect.Effect<RecordingFiles, CaptureFailed> {
    return Effect.suspend(() => {
      this.fiber = Effect.runFork(this.run());
      return Deferred.await(this.started);
    });
  }

  /** The time until resume() is not on the timeline. */
  pause(): void {
    if (this.desired === "recording") this.setDesired("paused");
  }

  resume(): void {
    if (this.desired === "paused") this.setDesired("recording");
  }

  /** What the server allows for this recording; the last value counts. */
  setServerMaxMs(maxMs: number): void {
    this.timeline?.setMaxMs(Math.min(this.options.maxMs, maxMs));
  }

  /** Ends capture. Resolves when the files are complete. */
  stop(): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.setDesired("stopped");
      return this.awaitEnd();
    });
  }

  awaitEnd(): Effect.Effect<void> {
    return this.fiber
      ? Fiber.await(this.fiber).pipe(Effect.asVoid)
      : Effect.void;
  }

  status(): CaptureStatus {
    return {
      state: this.state,
      error: this.error,
      tracks: this.tracks.map((track) => ({
        track,
        level: this.levels.get(track) ?? 0,
        capturedMs: this.timeline?.positionMs(track) ?? 0,
      })),
    };
  }

  /** The audio that still fits; a pause takes nothing of it. */
  private leftMs(): number {
    return this.timeline?.leftMs() ?? this.options.maxMs;
  }

  /** What the user is to know while the capture runs. */
  notices(): RecordingNotice[] {
    const { silentMicrophone, almostFull, systemAudio } = this;
    return [
      // "partial" is only in the log: most of the time nothing is missing.
      ...(systemAudio === "unavailable"
        ? [{ kind: "system_audio_unavailable" } as const]
        : []),
      ...(silentMicrophone ? [{ kind: "silent_microphone" } as const] : []),
      ...(almostFull
        ? [{ kind: "time_left", leftMs: this.leftMs() } as const]
        : []),
    ];
  }

  /** Set when the capture ended because its audio could not be written. */
  get stopReason(): StopReason | null {
    if (this.writeError === null) return null;
    return isDiskFull(this.writeError) ? "disk_full" : "write_failed";
  }

  private run(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      while (!this.isDesired("stopped")) {
        const changed = Deferred.await(this.desiredChanged);
        if (this.isDesired("paused")) {
          this.state = "paused";
          if (this.timeline) {
            const { timeline } = this;
            this.openPause = {
              atMs: Math.max(
                ...this.tracks.map((track) => timeline.positionMs(track)),
              ),
              startedAt: Date.now(),
            };
          }
          yield* changed;
          continue;
        }

        const result = yield* this.ticking(
          Effect.result(Effect.scoped(this.captureSession(changed))),
        );
        if (result._tag === "Success") {
          if (this.isDesired("paused")) {
            this.timeline?.equalize();
            this.flush();
          }
          continue;
        }

        this.error = result.failure.message;
        if (!this.files) break;
        this.state = "restarting";
        logger.noteRecording.warn("Restarting audio capture", {
          error: this.error,
        });
        // The time until the restart is a dropout, so the timeline keeps going.
        yield* this.ticking(
          Effect.raceFirst(
            changed,
            Effect.sleep(this.options.restartDelayMs ?? RESTART_DELAY_MS),
          ),
        );
      }
      this.finish();
    }).pipe(
      Effect.tapCause((cause) =>
        Effect.sync(() =>
          logger.noteRecording.error("Note recorder failed", { cause }),
        ),
      ),
    );
  }

  /** Ends without a failure when pause() or stop() was called. */
  private captureSession(changed: Effect.Effect<void>) {
    return Effect.gen({ self: this }, function* () {
      const anchored = yield* Deferred.make<void>();
      const session = yield* this.options.openCapture(this.options.mode, {
        onAnchor: () => {
          this.onAnchor();
          Deferred.doneUnsafe(anchored, Effect.void);
        },
        onFrame: (frame) => this.onFrame(frame),
        onSystemAudio: (state) => this.setSystemAudio(state),
      });
      const noAnchor = Deferred.await(anchored).pipe(
        Effect.timeoutOrElse({
          duration: ANCHOR_TIMEOUT_MS,
          orElse: () =>
            Effect.fail(
              new CaptureFailed({ message: "Helper does not respond" }),
            ),
        }),
        Effect.andThen(Effect.never),
      );
      yield* Effect.raceAllFirst([changed, session.awaitFailure, noAnchor]);
    });
  }

  private onAnchor(): void {
    if (!this.files) {
      try {
        this.files = this.options.createFiles(Date.now());
      } catch (error) {
        this.stopWithError("Cannot create note recording", error);
        return;
      }
      this.timeline = new RecordingTimeline(
        this.tracks,
        (track, pcm) => {
          const chunks = this.pending.get(track) ?? [];
          chunks.push(pcm);
          this.pending.set(track, chunks);
        },
        this.options.maxMs,
      );
      Deferred.doneUnsafe(this.started, Effect.succeed(this.files));
    }
    if (this.openPause) {
      const { atMs, startedAt } = this.openPause;
      this.openPause = null;
      this.files.addPause({ atMs, pausedMs: Date.now() - startedAt });
    }
    this.timeline!.startSession();
    this.setSystemAudio("ok");
    this.state = "recording";
    this.error = null;
  }

  private onFrame(frame: AudioFrame): void {
    // The raw microphone: the echo cancellation can make a quiet room silent.
    if (
      !this.microphoneHeard &&
      frame.source === "mic_raw" &&
      frame.samples.some((sample) => Math.abs(sample) > SILENT_PEAK)
    ) {
      this.microphoneHeard = true;
    }
    const track = trackForSource(frame, this.options.mode);
    if (!track) return;
    let peak = this.peaks.get(track) ?? 0;
    for (const sample of frame.samples) peak = Math.max(peak, Math.abs(sample));
    this.peaks.set(track, peak);
    this.timeline?.push(track, frame.sampleStartIndex, frame.samples);
  }

  private setSystemAudio(state: SystemAudioState): void {
    if (state === this.systemAudio) return;
    this.systemAudio = state;
    logger.noteRecording.warn("System audio changed", { state });
    this.options.onNotices();
  }

  /** Keeps the timeline and the files going while the effect runs. */
  private ticking<A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> {
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        let lastTick = performance.now();
        return setInterval(() => {
          const time = performance.now();
          this.timeline?.tick(time - lastTick);
          lastTick = time;
          this.updateLevels();
          this.updateNotices();
          this.flush();
          if (this.timeline?.isFull()) this.setDesired("stopped");
        }, TICK_MS);
      }),
      () => effect,
      (timer) => Effect.sync(() => clearInterval(timer)),
    );
  }

  private updateLevels(): void {
    for (const track of this.tracks) {
      const decayed = (this.levels.get(track) ?? 0) * 0.7;
      this.levels.set(track, Math.max(this.peaks.get(track) ?? 0, decayed));
    }
    this.peaks.clear();
  }

  private updateNotices(): void {
    const { silentMicrophoneMs = SILENT_MICROPHONE_MS } = this.options;
    const silentMicrophone =
      !this.microphoneHeard &&
      (this.timeline?.positionMs("mic") ?? 0) > silentMicrophoneMs;
    const almostFull = this.leftMs() <= TIME_LEFT_MS;
    if (
      silentMicrophone === this.silentMicrophone &&
      almostFull === this.almostFull
    ) {
      return;
    }
    this.silentMicrophone = silentMicrophone;
    this.almostFull = almostFull;
    this.options.onNotices();
  }

  private flush(): void {
    try {
      for (const [track, chunks] of this.pending) {
        if (chunks.length > 0) this.files!.append(track, Buffer.concat(chunks));
        this.pending.set(track, []);
      }
    } catch (error) {
      // For example a full disk. What is on disk stays and is uploaded.
      this.pending.clear();
      this.stopWithError("Cannot write note recording", error);
    }
  }

  private finish(): void {
    this.state = "stopped";
    if (!this.files) {
      const message = this.error ?? "Recording was stopped";
      Deferred.doneUnsafe(
        this.started,
        Effect.fail(new CaptureFailed({ message, cause: this.writeError })),
      );
      return;
    }
    this.timeline!.finish();
    this.flush();
    this.files.endCapture();
  }

  private stopWithError(message: string, error: unknown): void {
    logger.noteRecording.error(message, { error });
    this.error = errorMessage(error);
    this.writeError = error;
    this.setDesired("stopped");
  }

  private isDesired(desired: typeof this.desired): boolean {
    return this.desired === desired;
  }

  private setDesired(desired: "recording" | "paused" | "stopped"): void {
    if (this.desired === desired || this.desired === "stopped") return;
    this.desired = desired;
    const changed = this.desiredChanged;
    this.desiredChanged = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(changed, Effect.void);
  }
}

function trackForSource(
  frame: AudioFrame,
  mode: CaptureMode,
): NoteTrack | null {
  switch (frame.source) {
    case "system":
      return "system";
    // The echo-cancelled microphone; the helper gives it only in dual mode.
    case "mic_processed":
      return "mic";
    case "mic_raw":
      return mode === "mic" ? "mic" : null;
  }
}
