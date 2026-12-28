import { Deferred, Effect } from "effect";
import {
  CaptureFailed,
  type CaptureHandlers,
  type OpenCapture,
} from "../../../src/services/note-recording/capture-process";
import type {
  CapturedAudioSource,
  SystemAudioState,
} from "../../../src/services/note-recording/packet-protocol";
import type { CaptureMode } from "../../../src/services/note-recording/types";

const FRAME = 480;

export class FakeCaptureSession {
  closed = false;
  private position = 0;
  readonly failed = Deferred.makeUnsafe<never, CaptureFailed>();

  constructor(
    readonly mode: CaptureMode,
    private readonly handlers: CaptureHandlers,
  ) {}

  anchor(): void {
    this.handlers.onAnchor();
  }

  systemAudio(state: SystemAudioState): void {
    this.handlers.onSystemAudio(state);
  }

  /** Gives 10 ms frames of all sources of the mode; the value is constant. */
  emit(
    ms: number,
    value = 0.5,
    sources: CapturedAudioSource[] = this.mode === "dual"
      ? ["mic_raw", "mic_processed", "system"]
      : ["mic_raw"],
  ): void {
    for (let emitted = 0; emitted < ms; emitted += 10) {
      for (const source of sources) {
        this.handlers.onFrame({
          source,
          // The raw microphone must not be recorded in dual mode.
          samples: new Float32Array(FRAME).fill(
            this.mode === "dual" && source === "mic_raw" ? -0.9 : value,
          ),
          sampleStartIndex: this.position,
        });
      }
      this.position += FRAME;
    }
  }

  crash(): void {
    Deferred.doneUnsafe(
      this.failed,
      Effect.fail(new CaptureFailed({ message: "crashed" })),
    );
  }
}

/** The capture helper, without a process and without a microphone. */
export class FakeCapture {
  readonly sessions: FakeCaptureSession[] = [];
  /** Audio that the helper flushes when it stops. */
  tailMs = 0;

  get last(): FakeCaptureSession {
    return this.sessions.at(-1)!;
  }

  readonly open: OpenCapture = (mode, handlers) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const session = new FakeCaptureSession(mode, handlers);
        this.sessions.push(session);
        return session;
      }),
      (session) =>
        Effect.sync(() => {
          if (this.tailMs > 0) session.emit(this.tailMs);
          session.closed = true;
        }),
    ).pipe(
      Effect.map((session) => ({
        awaitFailure: Deferred.await(session.failed),
      })),
    );
}
