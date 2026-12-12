import fs from "node:fs";
import path from "node:path";
import { status as grpcStatus } from "@grpc/grpc-js";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  NoteRecordingService,
  type NoteRecordingServiceOptions,
} from "../../../src/services/note-recording/service";
import type { NoteTrack } from "../../../src/services/note-recording/types";
import { FakeCapture } from "./fake-capture";
import { Harness, sleep, TEST_TIMINGS, until } from "./harness";

const ALICE = "alice";
const BOB = "bob";

describe("note recording service", () => {
  let harness: Harness;
  let capture: FakeCapture;
  let enabled: boolean;
  const services: NoteRecordingService[] = [];

  beforeEach(async () => {
    harness = await Harness.start();
    capture = new FakeCapture();
    enabled = true;
  });
  afterEach(async () => {
    for (const service of services.splice(0)) {
      await Effect.runPromise(service.shutdown());
    }
    await harness.stop();
  });

  const makeService = (options: Partial<NoteRecordingServiceOptions> = {}) => {
    const { client, timings } = harness.deps();
    const service = new NoteRecordingService({
      isEnabled: () => enabled,
      // Each user has an own token, so the server sees who calls.
      auth: {
        token: (userId) => Effect.succeed(`token-${userId}`),
        refresh: () => Effect.void,
      },
      rootDir: harness.rootDir,
      client,
      timings,
      hints: Effect.succeed({ languages: ["en"], vocabulary: ["word"] }),
      chooseMode: Effect.succeed("dual"),
      openCapture: capture.open,
      ...options,
    });
    services.push(service);
    return service;
  };

  const start = async (service: NoteRecordingService) => {
    const { length } = capture.sessions;
    const started = Effect.runPromise(service.start());
    await until(() => capture.sessions.length > length, "session");
    capture.last.anchor();
    await started;
    return service.status().recordingId!;
  };
  const stop = (service: NoteRecordingService) =>
    Effect.runPromise(service.stop());

  const dir = (recordingId: string, root = harness.rootDir) =>
    path.join(root, recordingId);
  const readTracks = (recordingId: string, root = harness.rootDir) =>
    new Map(
      (["mic", "system"] as NoteTrack[]).map((track) => [
        track,
        fs.readFileSync(path.join(dir(recordingId, root), `${track}.pcm`)),
      ]),
    );
  const halfClosed = () =>
    until(
      () => harness.server.streams.some((stream) => stream.halfClosed),
      "half-close",
    );
  const expectServerHas = (
    recordingId: string,
    pcm: Map<NoteTrack, Buffer>,
  ) => {
    expect(harness.server.violations).toEqual([]);
    for (const [track, bytes] of pcm) {
      expect(bytes.length).toBeGreaterThan(0);
      expect(harness.server.storedBytes(recordingId, track).equals(bytes)).toBe(
        true,
      );
    }
  };
  const expectDeletedWhenSecured = async (recordingId: string) => {
    expect(fs.existsSync(dir(recordingId))).toBe(true);
    harness.server.recording(recordingId).secured = true;
    await until(() => !fs.existsSync(dir(recordingId)), "deleted files");
  };

  it("records, uploads live, and deletes the files when they are secured", async () => {
    const service = makeService();
    service.setUser(ALICE);
    const recordingId = await start(service);
    expect(recordingId).toMatch(/^rec_[a-z][a-z0-9]{23}$/);
    for (let step = 0; step < 15; step++) {
      capture.last.emit(200, 0.1 + step / 50);
      await sleep(20);
    }
    const { server } = harness;
    await until(() => server.streams.length === 1, "stream");
    await stop(service);
    expect(service.status()).toMatchObject({
      recordingId: null,
      capture: null,
    });
    const pcm = readTracks(recordingId);
    await halfClosed();
    expectServerHas(recordingId, pcm);
    expect(server.streams[0]!.open.spec).toMatchObject({
      recordingId,
      noteId: expect.stringMatching(/^nt_[a-z][a-z0-9]{23}$/),
      language: { languages: { items: [1] } },
      vocabulary: ["word"],
    });
    expect(server.streams[0]!.batches.some(({ backfill }) => !backfill)).toBe(
      true,
    );
    await expectDeletedWhenSecured(recordingId);
  });

  it("pause and resume: the pause is not in what the server gets", async () => {
    const service = makeService();
    service.setUser(ALICE);
    const recordingId = await start(service);
    capture.last.emit(1300, 0.2);
    await sleep(150);
    service.pause();
    await until(
      () => service.status().capture?.state === "paused",
      "paused capture",
    );
    // Longer than the dead time; the stream stays.
    await sleep(3 * TEST_TIMINGS.deadMs);
    service.resume();
    await until(() => capture.sessions.length === 2, "second session");
    capture.last.anchor();
    capture.last.emit(1300, 0.3);
    await sleep(150);
    await stop(service);
    const pcm = readTracks(recordingId);
    expect(pcm.get("mic")!.length / 32).toBeLessThan(2 * 1300 + 1000);
    await halfClosed();
    expectServerHas(recordingId, pcm);
    expect(harness.server.streams).toHaveLength(1);
  });

  it("app restart with an unfinished recording: NoteEnd and backfill", async () => {
    const { server } = harness;
    server.openAnswers.push({ code: grpcStatus.UNAVAILABLE });
    harness.proxy.refuse = true;
    const first = makeService();
    first.setUser(ALICE);
    const recordingId = await start(first);
    capture.last.emit(2300, 0.2);
    await until(
      () => fs.statSync(path.join(dir(recordingId), "mic.pcm")).size > 64_000,
      "audio on disk",
    );
    // The app dies here: no stop, no capture end. A copy of the folder is what
    // the next run finds.
    const crashed = path.join(harness.rootDir, "crashed");
    fs.cpSync(dir(recordingId), path.join(crashed, recordingId), {
      recursive: true,
    });
    fs.truncateSync(
      path.join(crashed, recordingId, "system.pcm"),
      fs.statSync(path.join(crashed, recordingId, "system.pcm")).size - 333,
    );
    await Effect.runPromise(first.shutdown());
    expect(server.streams).toEqual([]);

    harness.proxy.refuse = false;
    server.openAnswers.length = 0;
    const second = makeService({ rootDir: crashed });
    second.setUser(ALICE);
    await halfClosed();
    const pcm = readTracks(recordingId, crashed);
    expect(pcm.get("mic")!.length).toBe(pcm.get("system")!.length);
    expectServerHas(recordingId, pcm);
    expect(server.streams).toHaveLength(1);
    expect(server.streams[0]!.ends).toEqual([
      pcm.get("mic")!.length / (40 * 32),
    ]);
    expect(server.streams[0]!.batches.every(({ backfill }) => backfill)).toBe(
      true,
    );
  });

  it("app restart after the upload: only the status is asked", async () => {
    const first = makeService();
    first.setUser(ALICE);
    const recordingId = await start(first);
    capture.last.emit(1000);
    await stop(first);
    await halfClosed();
    await until(() => harness.server.statusCalls.length > 0, "status call");
    await Effect.runPromise(first.shutdown());

    const opened = harness.server.streams.length;
    const calls = harness.server.statusCalls.length;
    const second = makeService();
    second.setUser(ALICE);
    await until(
      () => harness.server.statusCalls.length > calls,
      "status call of the second run",
    );
    await expectDeletedWhenSecured(recordingId);
    expect(harness.server.streams).toHaveLength(opened);
  });

  it("app quit while recording: the capture end is saved", async () => {
    const service = makeService();
    service.setUser(ALICE);
    const recordingId = await start(service);
    capture.last.emit(700);
    await Effect.runPromise(service.shutdown());
    expect(capture.last.closed).toBe(true);
    const metadata = JSON.parse(
      fs.readFileSync(path.join(dir(recordingId), "recording.json"), "utf8"),
    );
    expect(metadata.captureEndBytes).toBe(
      fs.statSync(path.join(dir(recordingId), "mic.pcm")).size,
    );
  });

  it("another user signed in: no stream and no status call", async () => {
    const { server } = harness;
    const first = makeService();
    first.setUser(ALICE);
    const recordingId = await start(first);
    capture.last.emit(2000, 0.2);
    await until(
      () => server.storedWindows(recordingId, "mic").length > 0,
      "live audio",
    );
    // Alice signs out while she records: the stream ends, capture goes on.
    first.setUser(null);
    await until(() => server.lastStream.cancelled, "cancelled stream");
    capture.last.emit(1000, 0.3);
    first.setUser(BOB);
    await stop(first);
    await sleep(200);
    expect(server.streams).toHaveLength(1);
    expect(server.statusCalls).toEqual([]);

    first.setUser(ALICE);
    await halfClosed();
    expectServerHas(recordingId, readTracks(recordingId));
    expect(new Set(server.streams.map(({ token }) => token))).toEqual(
      new Set([`Bearer token-${ALICE}`]),
    );
    // Uploaded, but Bob must not ask for Alice's status either.
    await until(() => server.statusCalls.length > 0, "status call");
    first.setUser(BOB);
    await sleep(50);
    const calls = server.statusCalls.length;
    await sleep(200);
    expect(server.statusCalls.length).toBe(calls);
    expect(fs.existsSync(dir(recordingId))).toBe(true);
    first.setUser(ALICE);
    await expectDeletedWhenSecured(recordingId);
  });

  it("NOTE_ACCESS_DENIED: nothing more until the user changes", async () => {
    const { server } = harness;
    server.openAnswers.push({
      code: grpcStatus.PERMISSION_DENIED,
      reason: "NOTE_ACCESS_DENIED",
    });
    const service = makeService();
    service.setUser(ALICE);
    const recordingId = await start(service);
    capture.last.emit(1000);
    await stop(service);
    // The same user again (for example a token refresh) changes nothing.
    service.setUser(ALICE);
    await sleep(300);
    expect(server.streams).toHaveLength(1);
    expect(fs.existsSync(dir(recordingId))).toBe(true);
    service.setUser(null);
    service.setUser(ALICE);
    await halfClosed();
    expectServerHas(recordingId, readTracks(recordingId));
  });

  it("NOTE_DELETED while recording: capture ends and the files are deleted", async () => {
    const { server } = harness;
    const service = makeService();
    service.setUser(ALICE);
    const recordingId = await start(service);
    capture.last.emit(1000);
    await until(() => server.recording(recordingId) !== undefined, "open");
    server.lastStream.fail(grpcStatus.FAILED_PRECONDITION, "NOTE_DELETED");
    await until(() => !fs.existsSync(dir(recordingId)), "deleted files");
    expect(capture.last.closed).toBe(true);
    expect(service.status().capture).toBeNull();
    await sleep(200);
    expect(server.streams).toHaveLength(1);
  });

  it("two recordings: each has its own stream on its own connection", async () => {
    const { server } = harness;
    harness.proxy.refuse = true;
    const service = makeService();
    service.setUser(ALICE);
    const ids: string[] = [];
    for (let index = 0; index < 2; index++) {
      ids.push(await start(service));
      capture.last.emit(1100, 0.2 + index / 5);
      await stop(service);
      await until(() => service.status().capture === null, "stopped");
    }
    const pcm = ids.map((id) => readTracks(id));
    harness.proxy.refuse = false;
    await until(
      () => server.streams.filter((stream) => stream.halfClosed).length === 2,
      "both uploads",
    );
    ids.forEach((id, index) => expectServerHas(id, pcm[index]!));
    expect(new Set(server.streams.map(({ peer }) => peer)).size).toBe(
      server.streams.length,
    );
  });

  it("a failure in the app itself keeps the files and tries again", async () => {
    const service = makeService();
    service.setUser(ALICE);
    harness.proxy.refuse = true;
    const recordingId = await start(service);
    capture.last.emit(1000);
    await stop(service);
    const pcm = readTracks(recordingId);
    const micFile = path.join(dir(recordingId), "mic.pcm");
    fs.truncateSync(micFile, 100);
    harness.proxy.refuse = false;
    await until(
      () => harness.server.streams.length >= 2,
      "another stream after the short read",
    );
    expect(fs.existsSync(dir(recordingId))).toBe(true);
    fs.writeFileSync(micFile, pcm.get("mic")!);
    await halfClosed();
    expect(
      harness.server.storedBytes(recordingId, "mic").equals(pcm.get("mic")!),
    ).toBe(true);
  });

  it("needs a signed-in user, the feature, and one recording at a time", async () => {
    const service = makeService();
    const failure = () => Effect.runPromise(Effect.flip(service.start()));
    expect((await failure()).message).toBe("Sign in to record a note.");
    service.setUser(ALICE);
    await start(service);
    expect((await failure()).message).toBe("A recording is already running.");
    await stop(service);
    enabled = false;
    expect((await failure()).message).toBe("Note recording is not available.");
  });

  it("a start that fails leaves nothing behind", async () => {
    const service = makeService();
    service.setUser(ALICE);
    const started = Effect.runPromise(Effect.flip(service.start()));
    await until(() => capture.sessions.length === 1, "session");
    capture.last.crash();
    expect(await started).toMatchObject({
      _tag: "NoteRecordingFailed",
      message: "crashed",
    });
    expect(service.status()).toEqual({
      recordingId: null,
      capture: null,
      recordings: [],
    });
    await start(service);
  });

  it("does nothing while the feature is off, and continues when it is on", async () => {
    const { server } = harness;
    const service = makeService();
    service.setUser(ALICE);
    const recordingId = await start(service);
    capture.last.emit(1000);
    await until(() => server.streams.length === 1, "stream");
    enabled = false;
    service.refresh();
    await until(() => server.lastStream.cancelled, "cancelled stream");
    await stop(service);
    await sleep(200);
    expect(server.streams).toHaveLength(1);
    enabled = true;
    service.refresh();
    await halfClosed();
    expectServerHas(recordingId, readTracks(recordingId));
  });

  it("tells listeners about a recording and gives its view", async () => {
    const service = makeService({ chooseMode: Effect.succeed("mic") });
    service.setUser(ALICE);
    const changes: boolean[] = [];
    service.onRecordingChange((recording) => changes.push(recording));
    expect(service.view()).toBeNull();

    const recordingId = await start(service);
    expect(changes).toEqual([true]);
    capture.last.emit(1000, 0.4);
    await until(() => service.view()?.live === true, "live view");
    harness.server.lastStream.send({
      partial: { track: 1, startMs: 0, text: "hel" },
    });
    await until(() => service.view()?.partials.length === 1, "partial");
    expect(service.view()).toMatchObject({
      phase: "recording",
      tracks: [{ track: "mic" }],
      partials: [{ track: "mic", text: "hel" }],
    });

    harness.server.recording(recordingId).secured = true;
    await stop(service);
    await until(() => changes.length === 2, "capture end");
    expect(changes).toEqual([true, false]);
    // The view of the ended recording stays until its audio is sent.
    await until(() => service.view() === null, "no view");
  });
});
