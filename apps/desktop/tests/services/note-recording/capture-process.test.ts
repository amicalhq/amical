import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Effect, Exit, Scope } from "effect";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

const binary = vi.hoisted(() => ({ path: "" }));
vi.mock("../../../src/services/note-recording/capture-binary", () => ({
  assertAudioCaptureBinaryExists: () => binary.path,
}));

import { openAudioCapture } from "../../../src/services/note-recording/capture-process";
import type {
  AudioFrame,
  SystemAudioState,
} from "../../../src/services/note-recording/packet-protocol";
import { until } from "./harness";

// A stand-in for the helper: never the real one, which needs a microphone.
const HELPER = `
const packet = (value, version = 1) => {
  const payload = Buffer.from(new Float32Array(480).fill(value).buffer);
  const header = Buffer.alloc(32);
  header.writeUInt8(version, 0);
  header.writeUInt8(1, 1);
  header.writeUInt8(1, 2);
  header.writeUInt8(1, 3);
  header.writeUInt32LE(48000, 4);
  header.writeUInt32LE(payload.length, 24);
  return Buffer.concat([header, payload]);
};
const behaviour = process.env.TEST_HELPER;
process.stderr.write(
  JSON.stringify({ message: "Capture timeline anchored" }) + "\\n",
);
process.stdout.write(packet(0.1));
if (behaviour === "system-audio") {
  process.stderr.write('system-audio-event={"state":"unavailable"}\\n');
}
if (behaviour === "bad-packet") process.stdout.write(packet(0.1, 9));
if (behaviour === "exit") setTimeout(() => process.exit(3), 50);
const stop = () => {
  if (behaviour === "hang") return;
  const tail = Buffer.concat(Array.from({ length: 200 }, () => packet(0.9)));
  process.stdout.write(tail, () => process.exit(0));
};
// On Windows a signal does not let the helper write its tail.
if (behaviour === "windows") process.stdin.on("end", stop).resume();
else process.on("SIGTERM", stop);
setInterval(() => undefined, 1000);
`;

describe("audio capture process", () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "audio-capture-"));
    binary.path = path.join(dir, "helper.cjs");
    fs.writeFileSync(binary.path, `#!${process.execPath}\n${HELPER}`, {
      mode: 0o755,
    });
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const open = async (behaviour: string) => {
    vi.stubEnv("TEST_HELPER", behaviour);
    const scope = Effect.runSync(Scope.make());
    const frames: AudioFrame[] = [];
    const systemAudio: SystemAudioState[] = [];
    let anchors = 0;
    const session = await Effect.runPromise(
      openAudioCapture("mic", {
        onAnchor: () => {
          // The anchor comes before every frame.
          expect(frames).toEqual([]);
          anchors += 1;
        },
        onFrame: (frame) => frames.push(frame),
        onSystemAudio: (state) => systemAudio.push(state),
      }).pipe(Scope.provide(scope)),
    );
    return {
      frames,
      systemAudio,
      anchors: () => anchors,
      failure: () => Effect.runPromise(Effect.flip(session.awaitFailure)),
      close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
    };
  };

  it("gives the anchor once and the frames, also those from the stop", async () => {
    const capture = await open("normal");
    await until(() => capture.frames.length === 1, "frame");
    await capture.close();
    expect(capture.anchors()).toBe(1);
    expect(capture.frames).toHaveLength(201);
    expect(capture.frames[200]!.samples[0]).toBeCloseTo(0.9);
  });

  it("stops the helper on Windows without a signal", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const capture = await open("windows");
    await until(() => capture.frames.length === 1, "frame");
    await capture.close();
    expect(capture.frames).toHaveLength(201);
  });

  it("tells when the system audio is missing", async () => {
    const capture = await open("system-audio");
    await until(() => capture.systemAudio.length === 1, "state");
    expect(capture.systemAudio).toEqual(["unavailable"]);
    await capture.close();
  });

  it("fails when the helper exits on its own", async () => {
    const capture = await open("exit");
    expect(await capture.failure()).toMatchObject({
      _tag: "CaptureFailed",
      message: "Helper exited (code 3, signal null)",
    });
    await capture.close();
  });

  it("fails on a packet that does not conform", async () => {
    const capture = await open("bad-packet");
    expect((await capture.failure()).message).toContain(
      "Unsupported audio packet version: 9",
    );
    await capture.close();
  });

  it("kills a helper that does not stop", async () => {
    const capture = await open("hang");
    await until(() => capture.frames.length === 1, "frame");
    const before = performance.now();
    await capture.close();
    expect(performance.now() - before).toBeGreaterThan(1400);
    expect(performance.now() - before).toBeLessThan(2900);
  });

  it("fails when there is no helper", async () => {
    const { path: helper } = binary;
    binary.path = path.join(dir, "none");
    try {
      const capture = await open("normal");
      expect((await capture.failure()).message).toContain("ENOENT");
      await capture.close();
    } finally {
      binary.path = helper;
    }
  });
});
