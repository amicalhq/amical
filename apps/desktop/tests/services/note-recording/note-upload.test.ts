import fs from "node:fs";
import { status as grpcStatus } from "@grpc/grpc-js";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Harness,
  PACKET_BYTES,
  PACKET_MS,
  sleep,
  testPcm,
  testSpec,
  TEST_TIMINGS,
  until,
  WINDOW_MS,
  WINDOW_PACKETS,
  type TestRecording,
} from "./harness";
import type { FakeNoteServerOptions } from "./fake-note-server";

const MIC = 1;
const SYSTEM = 2;

describe("note upload", () => {
  let harness: Harness;

  const setup = async (options: Partial<FakeNoteServerOptions> = {}) => {
    harness = await Harness.start(options);
    return harness.server;
  };

  /** Ends the recording and checks what every scenario must give. */
  const finish = async (recording: TestRecording) => {
    const { server } = harness;
    if (recording.files.captureEndBytes === null) recording.endCapture();
    await until(
      () =>
        server.streams.some((stream) => stream.halfClosed) ||
        server.violations.length > 0,
      `half-close; ${JSON.stringify(recording.upload.status().stream)}`,
      10_000,
    );
    expect(server.violations).toEqual([]);
    expect(recording.storedMatchesFiles()).toBe(true);
    expect(server.recording(recording.id).endSeq).toBe(
      recording.pcm.get("mic")!.length / PACKET_BYTES,
    );
    // Nothing deletes the files before all_audio_stored.
    await until(() => server.statusCalls.length >= 2, "status calls");
    // The automatic summary can start.
    expect(harness.audioSent).toEqual([recording.id]);
    expect(fs.existsSync(recording.files.dir)).toBe(true);
    const { length } = server.streams;
    server.recording(recording.id).secured = true;
    expect(await recording.result()).toBe("secured");
    // The app opens no more after the half-close.
    expect(server.streams.length).toBe(length);
  };

  const liveBatches = (index: number, track = MIC) =>
    (harness.server.streams[index]?.batches ?? []).filter(
      (batch) => !batch.backfill && batch.track === track,
    );
  const backfillBatches = (index: number) =>
    (harness.server.streams[index]?.batches ?? []).filter(
      ({ backfill }) => backfill,
    );

  beforeEach(() => {
    harness = undefined as unknown as Harness;
  });
  afterEach(async () => {
    await harness?.stop();
  });

  it("first open: live audio of both tracks, CaptureEnd, half-close, secured", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(3 * WINDOW_MS + 300, 20);
    await finish(recording);

    expect(server.streams).toHaveLength(1);
    const [stream] = server.streams;
    expect(stream!.open).toMatchObject({
      spec: {
        recordingId: "rec_test",
        noteId: "nt_test",
        startedAtUnixMs: 1_700_000_000_000,
        tracks: [MIC, SYSTEM],
        vocabulary: ["word"],
      },
      encodings: [1],
      lastTranscriptSeq: 0,
    });
    expect(stream!.token).toBe("Bearer token-1");
    expect(liveBatches(0)[0]!.firstSeq).toBe(0);
    expect(backfillBatches(0)).toEqual([]);
    expect(recording.files.negotiated).toEqual({
      packetDurationMs: PACKET_MS,
      windowPackets: WINDOW_PACKETS,
    });
  });

  it("sends no track ahead of what the other one has in its file", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS);
    const ahead = testPcm(2 * WINDOW_MS, 99);
    recording.files.append("system", ahead);
    await until(
      () => server.storedWindows(recording.id, "system").length === 1,
      "window 0",
    );
    await sleep(100);
    const sent = liveBatches(0, SYSTEM).at(-1)!;
    expect(sent.firstSeq + sent.count).toBe(WINDOW_PACKETS);
    const late = testPcm(2 * WINDOW_MS, 98);
    recording.files.append("mic", late);
    recording.pcm.set("mic", Buffer.concat([recording.pcm.get("mic")!, late]));
    recording.pcm.set(
      "system",
      Buffer.concat([recording.pcm.get("system")!, ahead]),
    );
    await finish(recording);
  });

  it("records one track when the spec has only the microphone", async () => {
    await setup();
    const recording = harness.record(testSpec(["mic"]));
    recording.startUpload();
    await recording.capture(2 * WINDOW_MS, 20);
    await finish(recording);
  });

  it("resumes on a new connection after a reset", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS + 400, 20);
    await until(
      () => server.storedWindows(recording.id, "system").length === 1,
      "window 0",
    );
    // Text ends after the last stored window, at another place per track.
    server.setTranscribedUntil(recording.id, "mic", 28);
    server.setTranscribedUntil(recording.id, "system", 33);
    harness.proxy.reset();
    await recording.capture(3 * WINDOW_MS, 20);
    await finish(recording);

    expect(server.streams.length).toBe(2);
    expect(harness.proxy.connections).toBeGreaterThanOrEqual(2);
    expect(server.streams[1]!.peer).not.toBe(server.streams[0]!.peer);
    expect(liveBatches(1, MIC)[0]!.firstSeq).toBe(28);
    expect(liveBatches(1, SYSTEM)[0]!.firstSeq).toBe(33);
  });

  it("resumes after a silent drop: no event for the dead time", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS + 400, 20);
    harness.proxy.freeze();
    const frozenAt = performance.now();
    await recording.capture(2 * WINDOW_MS, 5);
    await until(() => server.streams.length === 2, "second stream");
    const reopenedAfter = server.streams[1]!.openedAt - frozenAt;
    expect(reopenedAfter).toBeGreaterThan(TEST_TIMINGS.deadMs - 50);
    expect(server.streams[1]!.peer).not.toBe(server.streams[0]!.peer);
    await finish(recording);
  });

  it("resumes after a silent drop during a pause", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS, 20);
    await until(
      () =>
        recording.upload
          .status()
          .stream?.tracks.every(
            ({ live }) => live!.received === WINDOW_PACKETS,
          ) === true,
      "everything received",
    );
    // No audio is sent, so only the missing events show the drop.
    harness.proxy.freeze();
    const frozenAt = performance.now();
    await until(() => server.streams.length === 2, "second stream");
    expect(server.streams[1]!.openedAt - frozenAt).toBeGreaterThan(
      TEST_TIMINGS.deadMs - 50,
    );
    await recording.capture(WINDOW_MS, 20);
    await finish(recording);
  });

  it("opens again when sent audio makes no progress although events come", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS, 20);
    harness.proxy.freezeUpload();
    const frozenAt = performance.now();
    await recording.capture(WINDOW_MS, 10);
    await until(() => server.streams.length === 2, "second stream");
    expect(server.streams[1]!.openedAt - frozenAt).toBeGreaterThan(
      TEST_TIMINGS.deadMs - 50,
    );
    await finish(recording);
  });

  it("opens again when StreamOpen gets no answer", async () => {
    const server = await setup();
    server.openAnswers.push("silent");
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(2 * WINDOW_MS, 2);
    await finish(recording);
    expect(server.streams).toHaveLength(2);
    expect(server.streams[0]!.batches).toEqual([]);
    expect(server.streams[0]!.cancelled).toBe(true);
    expect(
      server.streams[1]!.openedAt - server.streams[0]!.openedAt,
    ).toBeGreaterThan(TEST_TIMINGS.deadMs - 50);
  });

  it("waits longer between opens while the server is down", async () => {
    const server = await setup();
    for (let index = 0; index < 5; index++) {
      server.openAnswers.push({ code: grpcStatus.UNAVAILABLE });
    }
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS, 2);
    await finish(recording);
    const waits = server.streams
      .slice(1)
      .map(({ openedAt }, index) => openedAt - server.streams[index]!.openedAt);
    // 20, 40, 80, then the maximum while recording (100).
    expect(waits[1]!).toBeGreaterThan(waits[0]! * 1.3);
    expect(waits[2]!).toBeGreaterThan(waits[1]! * 1.3);
    expect(waits[4]!).toBeLessThan(TEST_TIMINGS.openWaitMaxRecordingMs + 60);
  });

  it("opens a new stream at once after GoAway, on the same connection", async () => {
    // A wait before this open would be seen.
    const server = await setup();
    const recording = harness.record(testSpec(), {
      openWaitMs: 2000,
      openWaitMaxRecordingMs: 2000,
    });
    recording.startUpload();
    await recording.capture(WINDOW_MS + 400, 20);
    server.setTranscribedUntil(recording.id, "mic", 28);
    const goAwayAt = performance.now();
    server.lastStream.send({ goAway: {} });
    await until(() => server.streams.length === 2, "second stream");
    expect(server.streams[1]!.openedAt - goAwayAt).toBeLessThan(500);
    expect(server.streams[0]!.cancelled).toBe(true);
    expect(server.streams[1]!.peer).toBe(server.streams[0]!.peer);
    await recording.capture(WINDOW_MS, 20);
    await finish(recording);
    expect(liveBatches(1)[0]!.firstSeq).toBe(28);
  });

  it("opens a new stream when the server ends it with OK", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS, 20);
    server.lastStream.fail(grpcStatus.OK);
    await recording.capture(WINDOW_MS, 20);
    await finish(recording);
    expect(server.streams).toHaveLength(2);
  });

  it("catches up at most live_catchup_ms and backfills the rest", async () => {
    const server = await setup({ liveCatchupMs: 1500 });
    const recording = harness.record();
    await recording.capture(5 * WINDOW_MS);
    recording.startUpload();
    await until(() => server.streams.length === 1, "stream");
    await until(() => liveBatches(0).length > 0, "live");
    // 3500 ms behind: in the middle of window 3.
    expect(liveBatches(0)[0]!.firstSeq).toBe(88);
    await recording.capture(WINDOW_MS, 20);
    await finish(recording);
    const windows = backfillBatches(0)
      .filter(({ track }) => track === MIC)
      .map(({ firstSeq }) => Math.floor(firstSeq / WINDOW_PACKETS));
    expect([...new Set(windows)]).toEqual([0, 1, 2, 3]);
  });

  it("reports the audio that came too late for live text", async () => {
    await setup({ liveCatchupMs: 2000 });
    const late = harness.record();
    await late.capture(40_000);
    late.startUpload();
    await until(() => harness.textGaps.length === 1, "gap");
    expect(harness.textGaps).toEqual([{ fromMs: 0, toMs: 38_000 }]);
    await finish(late);

    // The capture ended before the first stream: nothing gets text, also when
    // the recording is short.
    const offline = harness.record(testSpec(undefined, "rec_offline"));
    await offline.capture(5000);
    offline.endCapture();
    const toMs = offline.files.captureEndBytes! / 32;
    offline.startUpload();
    await until(() => harness.textGaps.length === 2, "second gap");
    expect(harness.textGaps.slice(1)).toEqual([{ fromMs: 0, toMs }]);
  });

  it("drop during catch-up: the next stream continues where text ended", async () => {
    const server = await setup();
    const recording = harness.record();
    await recording.capture(8 * WINDOW_MS);
    let dropped = false;
    server.onBatch = (_stream, batch) => {
      if (!dropped && batch.firstSeq >= 3 * WINDOW_PACKETS) {
        dropped = true;
        harness.proxy.reset();
      }
    };
    recording.startUpload();
    await until(() => server.streams.length === 2, "second stream");
    await recording.capture(WINDOW_MS, 20);
    await finish(recording);
    // The server stored windows, so text is finished up to their end.
    expect(liveBatches(1)[0]!.firstSeq).toBeGreaterThanOrEqual(WINDOW_PACKETS);
  });

  it("pause and resume: no audio for longer than the dead time", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS + 240, 20);
    await sleep(2 * TEST_TIMINGS.deadMs);
    await recording.capture(WINDOW_MS, 20);
    await finish(recording);
    expect(server.streams).toHaveLength(1);
  });

  it("a window cut by a drop is backfilled", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS + 400, 20);
    await until(
      () => server.storedWindows(recording.id, "system").length === 1,
      "window 0",
    );
    // Text is finished in the middle of window 1, so live starts there.
    server.setTranscribedUntil(recording.id, "mic", 30);
    server.setTranscribedUntil(recording.id, "system", 30);
    harness.proxy.reset();
    await until(() => server.streams.length === 2, "second stream");
    await until(() => liveBatches(1).length > 0, "live");
    expect(backfillBatches(1)).toEqual([]);
    await recording.capture(WINDOW_MS, 20);
    await finish(recording);
    expect(liveBatches(1)[0]!.firstSeq).toBe(30);
    const backfilled = backfillBatches(1).map(({ firstSeq }) => firstSeq);
    expect(Math.min(...backfilled)).toBe(WINDOW_PACKETS);
    expect(Math.max(...backfilled)).toBeLessThan(2 * WINDOW_PACKETS);
  });

  it("backfill is paced, and stops when live audio falls behind", async () => {
    const server = await setup({ liveCatchupMs: 0 });
    const recording = harness.record();
    await recording.capture(10 * WINDOW_MS);
    harness.gate.setRecording(() => recording.upload.liveWaitMs());
    server.progress = false;
    recording.startUpload();
    const backfilledBytes = () =>
      backfillBatches(0).reduce(
        (sum, { count }) => sum + count * PACKET_BYTES,
        0,
      );
    await until(() => backfilledBytes() > 0, "backfill");
    await sleep(100);
    // Nothing is acknowledged: at most 32 KiB while the app records.
    expect(backfilledBytes()).toBeGreaterThan(16 * 1024);
    expect(backfilledBytes()).toBeLessThanOrEqual(32 * 1024);

    // More than 5 s of live audio waits: no more backfill.
    await recording.capture(6000);
    server.progress = true;
    server.lastStream.send({
      progress: { live: [], backfillReceivedBytes: backfilledBytes() },
    });
    const before = backfillBatches(0).length;
    server.progress = false;
    await sleep(100);
    expect(backfillBatches(0).length).toBe(before);

    // Live audio is received: backfill continues.
    server.progress = true;
    await until(() => backfillBatches(0).length > before, "more backfill");
    harness.gate.setRecording(null);
    await finish(recording);
  });

  it("backfill may use 256 KiB when the app does not record", async () => {
    const server = await setup();
    const recording = harness.record();
    await recording.capture(10 * WINDOW_MS);
    recording.endCapture();
    server.progress = false;
    recording.startUpload();
    await until(() => server.streams.length === 1, "stream");
    await sleep(150);
    const bytes = backfillBatches(0).reduce(
      (sum, { count }) => sum + count * PACKET_BYTES,
      0,
    );
    expect(bytes).toBeGreaterThan(32 * 1024);
    expect(bytes).toBeLessThanOrEqual(256 * 1024);
    server.progress = true;
    await finish(recording);
  });

  it("backfill of another recording is paced while the app records", async () => {
    const server = await setup();
    const recording = harness.record();
    await recording.capture(10 * WINDOW_MS);
    recording.endCapture();
    let liveWaitMs = 6000;
    harness.gate.setRecording(() => liveWaitMs);
    recording.startUpload();
    await until(() => server.streams.length === 1, "stream");
    await sleep(100);
    expect(backfillBatches(0)).toEqual([]);
    liveWaitMs = 0;
    await finish(recording);
  });

  it("sends a live window again when its receipt never comes", async () => {
    const server = await setup();
    server.lostWindows.add(`${MIC}:0`);
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(2 * WINDOW_MS, 20);
    await until(() => backfillBatches(0).length > 0, "backfill");
    const [first] = backfillBatches(0);
    const lastLive = liveBatches(0).find(
      ({ firstSeq, count }) => firstSeq + count >= WINDOW_PACKETS,
    )!;
    expect(first!.firstSeq).toBe(0);
    expect(first!.at - lastLive.at).toBeGreaterThan(
      TEST_TIMINGS.receiptWaitMs - 10,
    );
    await finish(recording);
  });

  it("sends a window again and again, with a wait that doubles", async () => {
    const server = await setup();
    // The server has the window, but the first receipts are lost.
    server.onBatch = (_stream, batch) => {
      if (batch.backfill && batch.firstSeq === 0)
        starts.push(performance.now());
      if (starts.length < 4) server.lostReceipts.add(`${MIC}:0`);
      else server.lostReceipts.clear();
    };
    const starts: number[] = [];
    server.lostReceipts.add(`${MIC}:0`);
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS, 20);
    await until(() => starts.length >= 4, "fourth attempt", 5000);
    const waits = starts.slice(1).map((start, index) => start - starts[index]!);
    // 300, 600, then the maximum (600).
    expect(waits[0]!).toBeGreaterThan(2 * TEST_TIMINGS.receiptWaitMs - 10);
    expect(waits[1]!).toBeGreaterThan(4 * TEST_TIMINGS.receiptWaitMs - 10);
    expect(waits[2]!).toBeLessThan(TEST_TIMINGS.receiptWaitMaxMs + 150);
    await finish(recording);
  });

  it("skips the rest of a window that the server already has", async () => {
    const server = await setup({ windowPackets: 2 * WINDOW_PACKETS });
    server.lostReceipts.add(`${MIC}:0`);
    const recording = harness.record();
    harness.gate.setRecording(() => 0);
    recording.startUpload();
    await recording.capture(2 * WINDOW_MS, 20);
    await until(() => backfillBatches(0).length > 0, "backfill");
    await sleep(150);
    // The window is 5 batches. The receipt comes after the first one, when at
    // most one more is in flight (32 KiB).
    expect(backfillBatches(0).length).toBeLessThanOrEqual(2);
    await finish(recording);
  });

  it("sends CaptureEnd again when it was lost", async () => {
    const server = await setup();
    let lost = 0;
    server.onEnd = (stream) => {
      if (lost > 0) return true;
      lost += 1;
      harness.proxy.reset();
      expect(stream.ends).toHaveLength(1);
      return false;
    };
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(2 * WINDOW_MS + 200, 20);
    await finish(recording);
    expect(server.streams).toHaveLength(2);
    expect(server.streams[1]!.ends).toHaveLength(1);
    // Opened after capture ended: no live audio.
    expect(liveBatches(1)).toEqual([]);
  });

  it("drop after CaptureEndAck: no second CaptureEnd, the rest is backfilled", async () => {
    const server = await setup();
    const recording = harness.record();
    await recording.capture(4 * WINDOW_MS + 300);
    recording.endCapture();
    let dropped = false;
    server.onBatch = (_stream, batch) => {
      if (dropped || batch.firstSeq < 2 * WINDOW_PACKETS) return;
      dropped = true;
      harness.proxy.reset();
    };
    recording.startUpload();
    await finish(recording);
    expect(server.streams).toHaveLength(2);
    expect(server.streams.map(({ ends }) => ends.length)).toEqual([1, 0]);
    expect(backfillBatches(1).length).toBeGreaterThan(0);
  });

  it("sends the short last window again when its receipt never comes", async () => {
    const server = await setup();
    server.lostWindows.add(`${MIC}:1`);
    const recording = harness.record();
    recording.startUpload();
    // Needs no padding, so everything is received before capture ends.
    await recording.capture(1440, 20);
    await until(
      () =>
        recording.upload
          .status()
          .stream?.tracks.every(({ live }) => live!.received === 36) === true,
      "everything received",
    );
    await finish(recording);
    expect(backfillBatches(0)[0]!.firstSeq).toBe(WINDOW_PACKETS);
  });

  it("a recording made offline is sent after CaptureEnd, oldest window first", async () => {
    const server = await setup();
    harness.proxy.refuse = true;
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(4 * WINDOW_MS + 300, 40);
    recording.endCapture();
    expect(server.streams).toEqual([]);
    harness.proxy.refuse = false;
    await finish(recording);
    const [stream] = server.streams;
    expect(stream!.batches.every(({ backfill }) => backfill)).toBe(true);
    expect(stream!.ends).toHaveLength(1);
    const order = stream!.batches.map(({ firstSeq }) =>
      Math.floor(firstSeq / WINDOW_PACKETS),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("the shortest recording: no audio at all", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.endCapture();
    recording.startUpload();
    await finish(recording);
    expect(server.streams[0]!.ends).toEqual([0]);
  });

  it("cancels the stream when the upload is interrupted", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS, 20);
    await recording.interruptUpload();
    await until(() => server.lastStream.cancelled, "cancel");
    expect(fs.existsSync(recording.files.dir)).toBe(true);
  });

  it("asks for the segments that it does not have", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS, 20);
    server.lastStream.send({
      partial: { track: MIC, startMs: 0, text: "hel" },
    });
    await until(
      () => recording.upload.status().partials.length === 1,
      "partial",
    );
    server.addSegment(recording.id, {
      transcriptSeq: 1,
      track: MIC,
      startMs: 400,
      endMs: 900,
      text: "hello",
    });
    server.addSegment(recording.id, {
      transcriptSeq: 2,
      track: SYSTEM,
      startMs: 100,
      endMs: 300,
      text: "first",
    });
    await until(
      () => recording.upload.status().segments.length === 2,
      "segments",
    );
    expect(recording.upload.status()).toMatchObject({
      partials: [],
      segments: [
        { track: "system", startMs: 100, text: "first" },
        { track: "mic", startMs: 400, text: "hello" },
      ],
    });
    harness.proxy.reset();
    await until(() => server.streams.length === 2, "second stream");
    expect(server.streams[1]!.open.lastTranscriptSeq).toBe(2);
    await finish(recording);
    expect(recording.upload.status().segments).toHaveLength(2);
  });

  it("opens no more when a GoAway crosses the half-close", async () => {
    const server = await setup();
    server.onHalfClose = (stream) => stream.send({ goAway: {} });
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS, 20);
    await finish(recording);
    expect(server.streams).toHaveLength(1);
  });

  it("ignores a payload of a newer version", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS, 20);
    // Field 15 with an empty message.
    server.lastStream.send(Buffer.from([0x7a, 0x00]) as never);
    await recording.capture(WINDOW_MS, 20);
    await finish(recording);
    expect(server.streams).toHaveLength(1);
  });

  it.each(["RECORDING_DELETED", "PARENT_NOTE_DELETED"])(
    "%s ends the recording",
    async (reason) => {
      const server = await setup();
      const recording = harness.record();
      server.openAnswers.push({
        code: grpcStatus.FAILED_PRECONDITION,
        reason,
      });
      recording.startUpload();
      expect(await recording.result()).toBe("deleted");
      expect(server.streams).toHaveLength(1);
    },
  );

  it("RECORDING_DELETED in a status answer ends the recording", async () => {
    const server = await setup();
    const recording = harness.record();
    await recording.capture(WINDOW_MS);
    recording.endCapture();
    server.statusAnswers.push({
      code: grpcStatus.FAILED_PRECONDITION,
      reason: "RECORDING_DELETED",
    });
    recording.startUpload();
    expect(await recording.result()).toBe("deleted");
  });

  it("RECORDING_ACCESS_DENIED stops and keeps the files", async () => {
    const server = await setup();
    const recording = harness.record();
    server.openAnswers.push({
      code: grpcStatus.PERMISSION_DENIED,
      reason: "RECORDING_ACCESS_DENIED",
    });
    recording.startUpload();
    expect(await recording.result()).toBe("denied");
    expect(server.streams).toHaveLength(1);
    expect(fs.existsSync(recording.files.dir)).toBe(true);
  });

  it.each([
    { capture: "ended before the first open", live: false },
    { capture: "runs", live: true },
  ])(
    "sends nothing past max_end_seq when capture $capture",
    async ({ live }) => {
      // In the middle of the second window.
      const maxEndSeq = WINDOW_PACKETS + 5;
      const server = await setup({ maxEndSeq });
      const recording = harness.record();
      if (live) recording.startUpload();
      await recording.capture(3 * WINDOW_MS, live ? 20 : undefined);
      recording.endCapture();
      if (!live) recording.startUpload();
      await until(
        () => server.streams.some((stream) => stream.halfClosed),
        "half-close",
      );
      expect(server.violations).toEqual([]);
      expect(server.recording(recording.id).endSeq).toBe(maxEndSeq);
      for (const [track, pcm] of recording.pcm) {
        expect(
          server
            .storedBytes(recording.id, track)
            .equals(pcm.subarray(0, maxEndSeq * PACKET_BYTES)),
        ).toBe(true);
      }
    },
  );

  it("INVALID_REQUEST keeps the files and waits long", async () => {
    const server = await setup();
    const recording = harness.record();
    server.openAnswers.push({
      code: grpcStatus.INVALID_ARGUMENT,
      reason: "INVALID_REQUEST",
    });
    recording.startUpload();
    await recording.capture(WINDOW_MS);
    await finish(recording);
    expect(
      server.streams[1]!.openedAt - server.streams[0]!.openedAt,
    ).toBeGreaterThan(TEST_TIMINGS.invalidRequestWaitMs);
  });

  it.each([
    ["an unknown reason", { code: grpcStatus.NOT_FOUND, reason: "NEWER" }],
    [
      "a reason of another domain",
      {
        code: grpcStatus.FAILED_PRECONDITION,
        reason: "RECORDING_DELETED",
        domain: "other.example",
      },
    ],
    [
      "the reason UNSPECIFIED",
      { code: grpcStatus.INTERNAL, reason: "UNSPECIFIED" },
    ],
  ])("retries after %s", async (_name, answer) => {
    const server = await setup();
    const recording = harness.record();
    server.openAnswers.push(answer);
    recording.startUpload();
    await recording.capture(WINDOW_MS);
    await finish(recording);
    expect(server.streams).toHaveLength(2);
  });

  it("opens the first stream only when the server has the note", async () => {
    const server = await setup();
    const recording = harness.record();
    let onServer = false;
    const waits: string[] = [];
    harness.noteOnServer = (noteId, userId, onBlocked) =>
      Effect.gen(function* () {
        waits.push(`${noteId} ${userId}`);
        onBlocked(true);
        while (!onServer) yield* Effect.sleep(5);
      });
    recording.startUpload();
    await recording.capture(WINDOW_MS, 10);
    expect(server.streams).toEqual([]);
    expect(recording.upload.status().state).toBe("note cannot sync");
    // Capture goes on, and the audio is there for the stream.
    onServer = true;
    await until(() => recording.upload.status().state === "open", "open");
    // A recording that the server has opened needs no check.
    server.lastStream.fail(grpcStatus.UNAVAILABLE);
    await finish(recording);
    expect(waits).toEqual([`${testSpec().noteId} ${recording.files.userId}`]);
  });

  it("counts audio that the server secured at a new open as sent", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    await recording.capture(WINDOW_MS, 10);
    await until(() => server.streams.length === 1, "stream");
    server.recording(recording.id).secured = true;
    server.lastStream.fail(grpcStatus.UNAVAILABLE);
    expect(await recording.result()).toBe("secured");
    expect(harness.audioSent).toEqual([recording.id]);
  });

  it("NOTE_NOT_FOUND waits for the note again, and opens again", async () => {
    const server = await setup();
    const recording = harness.record();
    let waits = 0;
    harness.noteOnServer = () => Effect.sync(() => void waits++);
    server.openAnswers.push({
      code: grpcStatus.FAILED_PRECONDITION,
      reason: "NOTE_NOT_FOUND",
    });
    recording.startUpload();
    await recording.capture(WINDOW_MS);
    await finish(recording);
    expect(server.streams).toHaveLength(2);
    expect(waits).toBe(2);
  });

  it("UNAUTHENTICATED refreshes the token first", async () => {
    const server = await setup();
    const recording = harness.record();
    server.openAnswers.push({ code: grpcStatus.UNAUTHENTICATED });
    recording.startUpload();
    await recording.capture(WINDOW_MS);
    await finish(recording);
    expect(harness.refreshes).toEqual(["token-1"]);
    expect(server.streams.map(({ token }) => token)).toEqual([
      "Bearer token-1",
      "Bearer token-2",
    ]);
  });

  it("opens no stream while there is no token", async () => {
    const server = await setup();
    const recording = harness.record();
    harness.token = null;
    recording.startUpload();
    await recording.capture(WINDOW_MS, 10);
    expect(server.streams).toEqual([]);
    harness.token = "token-1";
    await finish(recording);
  });

  it("keeps the files through every other end of a stream", async () => {
    const server = await setup();
    const recording = harness.record();
    recording.startUpload();
    for (const code of [
      grpcStatus.OK,
      grpcStatus.NOT_FOUND,
      grpcStatus.INTERNAL,
      grpcStatus.DATA_LOSS,
    ]) {
      const { length } = server.streams;
      await recording.capture(400, 20);
      await until(() => server.streams.length > length - 1, "stream");
      await until(
        () => recording.upload.status().state === "open",
        "open stream",
      );
      const opened = server.streams.length;
      server.lastStream.fail(code);
      await until(() => server.streams.length > opened, "next stream");
      expect(fs.existsSync(recording.files.dir)).toBe(true);
    }
    await finish(recording);
  });
});
