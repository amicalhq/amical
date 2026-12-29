import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { NoteRecorder } from "../../../src/services/note-recording/recorder";
import { RecordingFiles } from "../../../src/services/note-recording/recording-files";
import {
  tracksForMode,
  type CaptureMode,
  type NoteTrack,
} from "../../../src/services/note-recording/types";
import { FakeCapture } from "./fake-capture";
import { cloudMode, sleep, testSpec, until } from "./harness";

describe("note recorder", () => {
  let root: string;
  let capture: FakeCapture;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "note-recorder-"));
    capture = new FakeCapture();
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const make = (mode: CaptureMode = "dual") =>
    new NoteRecorder({
      mode,
      maxMs: 60 * 60_000,
      openCapture: capture.open,
      createFiles: (startedAtUnixMs) =>
        RecordingFiles.create(root, cloudMode(), {
          ...testSpec(tracksForMode(mode)),
          startedAtUnixMs,
        }),
      onNotices: () => undefined,
      restartDelayMs: 50,
      silentMicrophoneMs: 300,
    });

  /** Starts and anchors the first session. */
  const start = async (recorder: NoteRecorder) => {
    const started = Effect.runPromise(recorder.start());
    await until(() => capture.sessions.length === 1, "session");
    capture.last.anchor();
    return await started;
  };
  const stop = (recorder: NoteRecorder) => Effect.runPromise(recorder.stop());

  /** The sound of a track in ms, from its first to its last loud sample. */
  const samples = (files: RecordingFiles, track: NoteTrack): Int16Array => {
    const bytes = fs.readFileSync(path.join(files.dir, `${track}.pcm`));
    return new Int16Array(new Uint8Array(bytes).buffer);
  };
  const loudMs = (files: RecordingFiles, track: NoteTrack) => {
    let count = 0;
    for (const sample of samples(files, track)) if (sample > 8000) count += 1;
    return count / 16;
  };

  it("tells of missing system audio until the helper or a new one has it", async () => {
    const recorder = make("dual");
    await start(recorder);
    capture.last.systemAudio("unavailable");
    expect(recorder.notices()).toEqual([{ kind: "system_audio_unavailable" }]);
    // The other output devices are recorded.
    capture.last.systemAudio("partial");
    expect(recorder.notices()).toEqual([]);
    capture.last.systemAudio("unavailable");
    expect(recorder.notices()).toEqual([{ kind: "system_audio_unavailable" }]);
    capture.last.crash();
    await until(() => capture.sessions.length === 2, "session");
    capture.last.anchor();
    expect(recorder.notices()).toEqual([]);
    await stop(recorder);
  });

  it("tells of a microphone without sound until its first sound", async () => {
    const recorder = make("mic");
    await start(recorder);
    expect(recorder.notices()).toEqual([]);
    // Less than the noise of a microphone that works.
    capture.last.emit(250, 0.0001);
    await sleep(250);
    expect(recorder.notices()).toEqual([]);
    capture.last.emit(100, 0.0001);
    await until(() => recorder.notices().length === 1, "notice");
    expect(recorder.notices()).toEqual([{ kind: "silent_microphone" }]);
    capture.last.emit(100);
    await until(() => recorder.notices().length === 0, "no notice");
    // Now it works; the user can mute it.
    capture.last.emit(300, 0);
    await sleep(600);
    expect(recorder.notices()).toEqual([]);
    await stop(recorder);
  });

  it("records the processed microphone and the system audio", async () => {
    const recorder = make();
    const before = Date.now();
    const files = await start(recorder);
    expect(files.spec.startedAtUnixMs).toBeGreaterThanOrEqual(before);
    expect(files.spec.startedAtUnixMs).toBeLessThanOrEqual(Date.now());
    capture.last.emit(1000);
    await until(() => files.capturedBytes("mic") > 0, "audio on disk");
    expect(files.captureEndBytes).toBeNull();
    expect(recorder.status()).toMatchObject({ state: "recording" });
    expect(recorder.status().tracks[0]!.level).toBeGreaterThan(0.4);

    capture.tailMs = 100;
    await stop(recorder);
    expect(capture.last.closed).toBe(true);
    expect(recorder.status().state).toBe("stopped");
    // 1100 ms, padded to a whole number of packets.
    expect(files.captureEndBytes).toBe(1440 * 32);
    for (const track of ["mic", "system"] as const) {
      expect(files.capturedBytes(track)).toBe(1440 * 32);
      // The tail that the helper gives when it stops is recorded too.
      expect(loudMs(files, track)).toBeCloseTo(1100, -1);
      expect(Math.min(...samples(files, track))).toBeGreaterThan(-2000);
    }
  });

  it("records only the microphone without system audio", async () => {
    const recorder = make("mic");
    const files = await start(recorder);
    capture.last.emit(480);
    await stop(recorder);
    expect(files.spec.tracks).toEqual(["mic"]);
    expect(files.captureEndBytes).toBe(480 * 32);
    expect(loudMs(files, "mic")).toBeCloseTo(480, -1);
  });

  it("does not put a pause on the timeline", async () => {
    const recorder = make();
    const files = await start(recorder);
    capture.last.emit(480);
    // The microphone is always a little behind.
    capture.last.emit(240, 0.5, ["system"]);
    recorder.pause();
    await until(() => recorder.status().state === "paused", "pause");
    expect(capture.last.closed).toBe(true);
    const paused = files.capturedBytes("mic");
    expect(paused).toBeGreaterThan(700 * 32);
    expect(files.capturedBytes("system")).toBe(paused);
    await sleep(1500);
    expect(files.capturedBytes("mic")).toBe(paused);

    recorder.resume();
    await until(() => capture.sessions.length === 2, "second session");
    capture.last.anchor();
    capture.last.emit(480);
    await stop(recorder);
    expect(loudMs(files, "mic")).toBeCloseTo(960, -1);
    // 720 ms before, 480 ms after, and at most the start of the helper.
    expect(files.captureEndBytes).toBeLessThanOrEqual(1440 * 32);
    // Where the pause was and how long, for the clock times after it.
    expect(files.pauses).toHaveLength(1);
    expect(files.pauses[0]!.atMs).toBeCloseTo(paused / 32, -1);
    expect(files.pauses[0]!.pausedMs).toBeGreaterThanOrEqual(1500);
  });

  it("starts the helper again when it fails; the dropout is silence", async () => {
    const recorder = make();
    const files = await start(recorder);
    capture.last.emit(480);
    capture.last.crash();
    await until(() => recorder.status().state === "restarting", "restart");
    expect(recorder.status().error).toBe("crashed");
    await until(() => capture.sessions.length === 2, "second session");
    await sleep(1300);
    capture.last.anchor();
    capture.last.emit(480);
    await stop(recorder);
    expect(loudMs(files, "mic")).toBeCloseTo(960, -1);
    const endMs = files.captureEndBytes! / 32;
    expect(endMs).toBeGreaterThan(480 + 1300 + 480 - 100);
    expect(endMs).toBeLessThan(480 + 1300 + 480 + 1000);
  });

  it("fails to start when the helper fails at once, and leaves no files", async () => {
    const recorder = make();
    const started = Effect.runPromise(Effect.flip(recorder.start()));
    await until(() => capture.sessions.length === 1, "session");
    capture.last.crash();
    expect((await started).message).toBe("crashed");
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("can be stopped before the first audio", async () => {
    const recorder = make();
    const started = Effect.runPromise(Effect.flip(recorder.start()));
    await until(() => capture.sessions.length === 1, "session");
    await stop(recorder);
    expect((await started)._tag).toBe("CaptureFailed");
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("stops when audio cannot be written", async () => {
    const recorder = make();
    const files = await start(recorder);
    files.append = () => {
      throw new Error("disk is full");
    };
    capture.last.emit(100);
    await Effect.runPromise(recorder.awaitEnd());
    expect(recorder.status()).toMatchObject({
      state: "stopped",
      error: "disk is full",
    });
    expect(files.captureEndBytes).not.toBeNull();
  });
});
