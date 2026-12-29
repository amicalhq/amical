import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Effect, Fiber, Option } from "effect";
import { vi } from "vite-plus/test";
import {
  NoteUpload,
  type NoteOnServer,
  type NoteUploadDeps,
  type NoteUploadResult,
  type NoteUploadTimings,
} from "../../../src/services/note-recording/note-upload";
import {
  RecordingFiles,
  type NoteSpec,
} from "../../../src/services/note-recording/recording-files";
import type { NoteTrack } from "../../../src/services/note-recording/types";
import type { RecordingMode } from "../../../src/services/meeting-notes/recording-mode";
import { UploadGate } from "../../../src/services/note-recording/upload-gate";
import { ChaosProxy } from "./chaos-proxy";
import { FakeNoteServer, type FakeNoteServerOptions } from "./fake-note-server";

export const USER = "user-1";
export const PACKET_MS = 40;
export const PACKET_BYTES = PACKET_MS * 32;
export const WINDOW_PACKETS = 25;
export const WINDOW_MS = PACKET_MS * WINDOW_PACKETS;

// The contract's times, scaled down.
export const TEST_TIMINGS: NoteUploadTimings = {
  deadMs: 400,
  receiptWaitMs: 150,
  receiptWaitMaxMs: 600,
  openWaitMs: 20,
  openWaitMaxRecordingMs: 100,
  openWaitMaxMs: 200,
  statusPollMs: 40,
  invalidRequestWaitMs: 500,
  noteWaitMs: 100,
  failureWaitMs: 50,
  tickMs: 10,
};

const SERVER_OPTIONS: FakeNoteServerOptions = {
  packetMs: PACKET_MS,
  windowPackets: WINDOW_PACKETS,
  liveCatchupMs: 60_000,
  maxEndSeq: 1_000_000,
  progressMs: 30,
};

export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function until(
  condition: () => boolean,
  description: string,
  timeoutMs = 5000,
): Promise<void> {
  await vi.waitFor(
    () => {
      if (!condition()) throw new Error(`Timeout: ${description}`);
    },
    { timeout: timeoutMs, interval: 5 },
  );
}

/** Different bytes everywhere, so that audio at the wrong place is seen. */
export function testPcm(ms: number, seed: number): Buffer {
  const pcm = Buffer.alloc(ms * 32);
  let state = seed * 2654435761 + 1;
  for (let offset = 0; offset < pcm.length; offset += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    pcm.writeUInt32LE(state, offset);
  }
  return pcm;
}

/** A cloud recording that this user uploads. */
export const cloudMode = (userId = USER): RecordingMode => ({
  processing: "cloud",
  ownerAccountId: userId,
  uploadUserId: userId,
});

/** A recording that stays on the device. */
export const localMode = (owner: string | null = USER): RecordingMode => ({
  processing: "local",
  ownerAccountId: owner,
  uploadUserId: null,
});

export function testSpec(
  tracks: NoteTrack[] = ["mic", "system"],
  recordingId = "rec_test",
): NoteSpec {
  return {
    recordingId,
    noteId: "nt_test",
    startedAtUnixMs: 1_700_000_000_000,
    tracks,
    vocabulary: ["word"],
  };
}

/** A server, a network, and recordings whose capture the test writes. */
export class Harness {
  readonly proxy: ChaosProxy;
  readonly gate = new UploadGate();
  readonly rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "note-recording-"));
  readonly refreshes: string[] = [];
  /** The highest seq of live text that each recording wrote. */
  readonly liveSeqs = new Map<string, number>();
  token: string | null = "token-1";
  /** The server has every note, unless a test says otherwise. */
  noteOnServer: NoteOnServer = () => Effect.void;
  /** The parts without live text that the uploads found, in call order. */
  readonly textGaps: { fromMs: number; toMs: number }[] = [];
  /** The recordings whose audio the server has, in call order. */
  readonly audioSent: string[] = [];

  private constructor(readonly server: FakeNoteServer) {
    this.proxy = new ChaosProxy(() => server.port);
  }

  static async start(
    options: Partial<FakeNoteServerOptions> = {},
  ): Promise<Harness> {
    const server = new FakeNoteServer({ ...SERVER_OPTIONS, ...options });
    const harness = new Harness(server);
    await server.start();
    await harness.proxy.start();
    return harness;
  }

  deps(timings: Partial<NoteUploadTimings> = {}): NoteUploadDeps {
    return {
      noteOnServer: (...args) => this.noteOnServer(...args),
      onAudioSent: (recordingId) => this.audioSent.push(recordingId),
      onMaxMs: () => undefined,
      onTextGap: (gap) => this.textGaps.push(gap),
      onProgress: () => undefined,
      client: () => ({
        endpoint: `http://127.0.0.1:${this.proxy.port}`,
        userAgent: "test-agent",
        clientInfo: {
          client: "desktop",
          version: "0.0.0-test",
          platform: "macos",
          locale: "en",
        },
      }),
      auth: {
        token: () => Effect.sync(() => this.token),
        refresh: () =>
          Effect.sync(() => {
            this.refreshes.push(this.token ?? "");
            this.token = `token-${this.refreshes.length + 1}`;
          }),
      },
      gate: this.gate,
      timings: { ...TEST_TIMINGS, ...timings },
      transcript: {
        lastLiveSeq: (recordingId) => this.liveSeqs.get(recordingId) ?? 0,
        writeLiveSegment: (recordingId, { transcriptSeq }) => {
          this.liveSeqs.set(recordingId, transcriptSeq);
        },
      },
    };
  }

  record(
    spec: NoteSpec = testSpec(),
    timings: Partial<NoteUploadTimings> = {},
  ): TestRecording {
    return new TestRecording(
      RecordingFiles.create(this.rootDir, cloudMode(), spec),
      this.deps(timings),
      this,
    );
  }

  async stop(): Promise<void> {
    this.server.stop();
    this.proxy.stop();
    fs.rmSync(this.rootDir, { recursive: true, force: true });
  }
}

export class TestRecording {
  readonly upload: NoteUpload;
  /** What capture wrote; stays when the files are deleted. */
  readonly pcm = new Map<NoteTrack, Buffer>();
  private fiber: Fiber.Fiber<NoteUploadResult> | null = null;

  constructor(
    readonly files: RecordingFiles,
    deps: NoteUploadDeps,
    private readonly harness: Harness,
  ) {
    this.upload = new NoteUpload(files, deps);
    for (const track of files.spec.tracks) this.pcm.set(track, Buffer.alloc(0));
  }

  get id(): string {
    return this.files.recordingId;
  }

  /** Captures audio on all tracks; with realtimeFactor, in 200 ms steps. */
  async capture(ms: number, realtimeFactor?: number): Promise<void> {
    const step = realtimeFactor ? 200 : ms;
    for (let captured = 0; captured < ms; captured += step) {
      this.files.spec.tracks.forEach((track, index) => {
        const before = this.pcm.get(track)!;
        const seed = before.length + index * 7 + 1;
        const chunk = testPcm(Math.min(step, ms - captured), seed);
        this.files.append(track, chunk);
        this.pcm.set(track, Buffer.concat([before, chunk]));
      });
      if (realtimeFactor) await sleep(step / realtimeFactor);
    }
  }

  endCapture(): void {
    this.files.endCapture();
    for (const [track, pcm] of this.pcm) {
      const padding = Buffer.alloc(this.files.captureEndBytes! - pcm.length);
      this.pcm.set(track, Buffer.concat([pcm, padding]));
    }
  }

  startUpload(): void {
    this.fiber = Effect.runFork(this.upload.run());
  }

  async interruptUpload(): Promise<void> {
    if (this.fiber) await Effect.runPromise(Fiber.interrupt(this.fiber));
  }

  async result(timeoutMs = 10_000): Promise<NoteUploadResult> {
    const result = await Effect.runPromise(
      Fiber.join(this.fiber!).pipe(Effect.timeoutOption(timeoutMs)),
    );
    if (Option.isNone(result)) {
      throw new Error(
        `Upload is not done: ${JSON.stringify(this.upload.status())}`,
      );
    }
    return result.value;
  }

  get windowCount(): number {
    return Math.ceil(
      this.pcm.get("mic")!.length /
        (PACKET_BYTES * this.harness.server.options.windowPackets),
    );
  }

  /** Every window that the server stored has exactly the bytes of the file. */
  storedMatchesFiles(): boolean {
    return [...this.pcm].every(([track, pcm]) => {
      const windows = this.harness.server.storedWindows(this.id, track);
      return (
        windows.length === this.windowCount &&
        this.harness.server.storedBytes(this.id, track).equals(pcm)
      );
    });
  }
}
