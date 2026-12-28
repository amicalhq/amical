import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { Data, Deferred, Duration, Effect, type Scope } from "effect";
import split2 from "split2";
import { logger } from "../../main/logger";
import { isWindows } from "../../utils/platform";
import { assertAudioCaptureBinaryExists } from "./capture-binary";
import {
  createPacketReader,
  isTimelineAnchor,
  systemAudioStateOf,
  type AudioFrame,
  type SystemAudioState,
} from "./packet-protocol";
import { errorMessage, type CaptureMode } from "./types";

// A stop that the helper can finish, then this grace, then a kill.
const TERMINATION_GRACE = Duration.millis(1500);

/**
 * The helper could not start, sent a bad packet, or exited on its own; or the
 * files of the recording could not be made (the cause).
 */
export class CaptureFailed extends Data.TaggedError("CaptureFailed")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export interface CaptureHandlers {
  /** Sample index 0 is now. Called before the first frame. */
  readonly onAnchor: () => void;
  readonly onFrame: (frame: AudioFrame) => void;
  readonly onSystemAudio: (state: SystemAudioState) => void;
}

export interface CaptureSession {
  /** Fails when the helper crashes, exits on its own or sends a bad packet. */
  readonly awaitFailure: Effect.Effect<never, CaptureFailed>;
}

/**
 * Starts the helper. Closing the scope stops it and waits until its last
 * frames were delivered, so no process outlives the scope.
 */
export type OpenCapture = (
  mode: CaptureMode,
  handlers: CaptureHandlers,
) => Effect.Effect<CaptureSession, CaptureFailed, Scope.Scope>;

type CaptureChild = ChildProcessByStdio<Writable, Readable, Readable>;

export const openAudioCapture: OpenCapture = (mode, handlers) =>
  Effect.gen(function* () {
    const failed = yield* Deferred.make<never, CaptureFailed>();
    // "close", not "exit": the helper flushes its tail when it stops, and
    // "close" comes after the pipes are drained.
    const closed = yield* Deferred.make<void>();

    const reader = createPacketReader();
    let anchored = false;
    let dead = false;
    let stopping = false;

    const anchor = () => {
      if (anchored) return;
      anchored = true;
      handlers.onAnchor();
    };

    const fail = (message: string) => {
      if (dead || stopping) return;
      dead = true;
      logger.noteRecording.error("Audio capture helper failed", {
        mode,
        message,
      });
      Deferred.doneUnsafe(failed, Effect.fail(new CaptureFailed({ message })));
    };

    const onStdout = (chunk: Buffer) => {
      if (dead) return;
      try {
        for (const frame of reader.push(chunk)) {
          // The anchor line comes on the other pipe and can be read later.
          anchor();
          handlers.onFrame(frame);
        }
      } catch (cause) {
        fail(`Malformed capture packet: ${errorMessage(cause)}`);
      }
    };

    const onStderrLine = (line: string) => {
      if (isTimelineAnchor(line)) anchor();
      const systemAudio = systemAudioStateOf(line);
      if (systemAudio) handlers.onSystemAudio(systemAudio);
      logger.noteRecording.debug("Audio capture helper", { line });
    };

    const release = (child: CaptureChild) =>
      Effect.gen(function* () {
        stopping = true;
        // On Windows each signal kills at once; the helper there stops when its
        // stdin ends.
        const askToStop = () =>
          isWindows() ? child.stdin.end() : child.kill("SIGTERM");
        // Bounded: a child that hangs in a driver call never exits.
        for (const stop of [askToStop, () => child.kill("SIGKILL")]) {
          if (yield* Deferred.isDone(closed)) return;
          stop();
          yield* Deferred.await(closed).pipe(
            Effect.timeoutOption(TERMINATION_GRACE),
          );
        }
      });

    yield* Effect.acquireRelease(
      Effect.try({
        try: (): CaptureChild => {
          const child = spawn(
            assertAudioCaptureBinaryExists(),
            ["--mode", mode],
            { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
          );
          child.stdin.on("error", () => undefined);
          child.stdout.on("data", onStdout);
          child.stderr.pipe(split2()).on("data", onStderrLine);
          child.on("error", (error) => fail(error.message));
          child.on("close", (code, signal) => {
            Deferred.doneUnsafe(closed, Effect.void);
            fail(`Helper exited (code ${code}, signal ${signal})`);
          });
          return child;
        },
        catch: (cause) => new CaptureFailed({ message: errorMessage(cause) }),
      }),
      release,
    );

    return { awaitFailure: Deferred.await(failed) };
  });
