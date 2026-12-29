import fs from "node:fs";
import path from "node:path";
import { status as grpcStatus } from "@grpc/grpc-js";
import { Effect } from "effect";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { updateSettingsSection } from "../../../src/db/app-settings";
import { listNoteRecordings } from "../../../src/db/note-recordings";
import { createNote } from "../../../src/db/notes";
import {
  noteRecordings,
  notes,
  noteTranscripts,
  noteTranscriptSegments,
} from "../../../src/db/schema";
import {
  applyPullPages,
  beginUserSyncSession,
  pauseSyncSession,
} from "../../../src/db/sync";
import type { RecordingMode } from "../../../src/services/meeting-notes/recording-mode";
import type { NoteSpeechModel } from "../../../src/services/meeting-notes/speech-model";
import { NoteTranscriptStore } from "../../../src/services/meeting-notes/transcript-store";
import NotesService from "../../../src/services/notes-service";
import { RecordingFiles } from "../../../src/services/note-recording/recording-files";
import {
  NoteRecordingService,
  type NoteRecordingRef,
  type NoteRecordingServiceOptions,
} from "../../../src/services/note-recording/service";
import {
  MAX_NOTE_RECORDING_MS,
  type NoteTrack,
} from "../../../src/services/note-recording/types";
import { createTestDatabase, type TestDatabase } from "../../helpers/test-db";
import { setTestDatabase } from "../../setup";
import { FakeCapture } from "./fake-capture";
import {
  cloudMode,
  Harness,
  localMode,
  sleep,
  TEST_TIMINGS,
  testPcm,
  testSpec,
  until,
} from "./harness";

const ALICE = "alice";
const BOB = "bob";
const DAY_MS = 24 * 60 * 60 * 1000;
const CLOUD: NoteSpeechModel = { status: "cloud" };
const LOCAL: NoteSpeechModel = { status: "local", id: "model-a" };

describe("note recording service", () => {
  let database: TestDatabase;
  let harness: Harness;
  let capture: FakeCapture;
  let enabled: boolean;
  let speechModel: NoteSpeechModel;
  let transcripts: NoteTranscriptStore;
  const services: NoteRecordingService[] = [];

  beforeEach(async () => {
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
    harness = await Harness.start();
    capture = new FakeCapture();
    enabled = true;
    speechModel = CLOUD;
    transcripts = new NoteTranscriptStore();
  });
  afterEach(async () => {
    for (const service of services.splice(0)) {
      await Effect.runPromise(service.shutdown());
    }
    transcripts.close();
    await harness.stop();
    await database.close();
  });

  const makeService = (options: Partial<NoteRecordingServiceOptions> = {}) => {
    const { client, timings, noteOnServer } = harness.deps();
    const service = new NoteRecordingService({
      isLocalEnabled: () => enabled,
      isCloudEnabled: () => enabled,
      speechModel: Effect.sync(() => speechModel),
      // Each user has an own token, so the server sees who calls.
      auth: {
        token: (userId) => Effect.succeed(`token-${userId}`),
        refresh: () => Effect.void,
      },
      rootDir: harness.rootDir,
      client,
      timings,
      hints: Effect.succeed({ languages: ["en"], vocabulary: ["word"] }),
      askPermissions: Effect.succeed("on"),
      openCapture: capture.open,
      transcript: transcripts,
      noteOnServer,
      ...options,
    });
    services.push(service);
    return service;
  };

  /** The account that a new note and a new recording get. */
  const setAccount = (sub: string, isAuthenticated = true) =>
    updateSettingsSection("auth", {
      isAuthenticated,
      idToken: null,
      accessToken: null,
      refreshToken: null,
      expiresAt: null,
      userInfo: { sub },
    });
  const newNote = async () => (await createNote({ title: "Meeting" })).id;
  const rows = () =>
    database.db.select().from(noteRecordings).orderBy(noteRecordings.id).all();
  const row = (recordingId: string) =>
    rows().find(({ id }) => id === recordingId);

  const start = async (service: NoteRecordingService, noteId?: string) => {
    noteId ??= await newNote();
    const { length } = capture.sessions;
    const started = Effect.runPromise(service.start(noteId));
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

  it("records into a note, uploads live, and deletes the files when they are secured", async () => {
    await setAccount(ALICE);
    const service = makeService();
    const sent: unknown[] = [];
    service.on("audio-sent", (recording) => sent.push(recording));
    service.setUser(ALICE);
    const noteId = await newNote();
    const recordingId = await start(service, noteId);
    expect(recordingId).toMatch(/^rec_[a-z][a-z0-9]{23}$/);
    expect(rows()).toMatchObject([
      {
        id: recordingId,
        noteId,
        accountId: ALICE,
        processing: "cloud",
        tracks: ["mic", "system"],
        audioState: "capturing",
      },
    ]);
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
    expect(row(recordingId)).toMatchObject({
      audioState: "on_device",
      durationMs: pcm.get("mic")!.length / 32,
    });
    await halfClosed();
    expectServerHas(recordingId, pcm);
    // The automatic summary can start; the files stay until all_audio_stored.
    await until(() => row(recordingId)?.audioState === "sent", "sent row");
    expect(sent).toEqual([{ recordingId, noteId }]);
    expect(server.streams[0]!.open.spec).toMatchObject({
      recordingId,
      noteId,
      language: { languages: { items: [1] } },
      vocabulary: ["word"],
    });
    expect(server.streams[0]!.batches.some(({ backfill }) => !backfill)).toBe(
      true,
    );
    await expectDeletedWhenSecured(recordingId);
    await until(
      () => row(recordingId)?.audioState === "uploaded",
      "uploaded row",
    );
  });

  it.each([
    { state: "signed out", signedIn: null, owner: null },
    { state: "signed in", signedIn: ALICE, owner: ALICE },
    { state: "credentials expired", signedIn: null, owner: ALICE },
  ])(
    "with a local speech model, $state: a local recording that never uploads",
    async ({ signedIn, owner }) => {
      if (owner) await setAccount(owner, signedIn !== null);
      speechModel = LOCAL;
      const service = makeService();
      service.setUser(signedIn);
      const noteId = await newNote();
      const recordingId = await start(service, noteId);
      capture.last.emit(1000);
      await stop(service);
      expect(rows()).toMatchObject([
        {
          id: recordingId,
          noteId,
          accountId: owner,
          processing: "local",
          audioState: "on_device",
        },
      ]);
      expect(
        JSON.parse(
          fs.readFileSync(
            path.join(dir(recordingId), "recording.json"),
            "utf8",
          ),
        ),
      ).toMatchObject({
        userId: null,
        processing: "local",
        ownerAccountId: owner,
        spec: { noteId },
      });
      expect(service.status().recordings).toEqual([]);
      // The audio stays 30 days when no transcript gets made.
      const deleteAfterMs = row(recordingId)!.audioDeleteAfterMs!;
      expect(deleteAfterMs).toBeGreaterThan(Date.now() + 29 * DAY_MS);
      expect(deleteAfterMs).toBeLessThanOrEqual(Date.now() + 30 * DAY_MS);
      service.setUser(ALICE);
      await sleep(200);
      expect(harness.server.streams).toEqual([]);
      expect(harness.server.statusCalls).toEqual([]);
      expect(fs.existsSync(dir(recordingId))).toBe(true);
    },
  );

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

  it("app restart with an unfinished recording: CaptureEnd and backfill", async () => {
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

  it("keeps the live text, and a stream after a restart continues it", async () => {
    const { server } = harness;
    const first = makeService();
    first.setUser(ALICE);
    const noteId = await newNote();
    const recordingId = await start(first, noteId);
    capture.last.emit(1000);
    await until(() => server.streams.length === 1, "stream");
    const segment = { track: 1, startMs: 400, endMs: 900, text: "hello" };
    server.addSegment(recordingId, { ...segment, transcriptSeq: 1 });
    server.addSegment(recordingId, { ...segment, transcriptSeq: 2 });
    // A segment that comes again replaces the one with its seq.
    server.lastStream.send({
      segment: { ...segment, transcriptSeq: 2, text: "hello there" },
    });
    const text = () =>
      transcripts
        .segments(recordingId, 0, { afterSeq: 0, limit: 10 })
        .map(({ seq, track, startMs, endMs, text }) => ({
          seq,
          track,
          startMs,
          endMs,
          text,
        }));
    await until(() => text()[1]?.text === "hello there", "stored text");
    expect(text()).toEqual([
      { seq: 1, track: "mic", startMs: 400, endMs: null, text: "hello" },
      { seq: 2, track: "mic", startMs: 400, endMs: null, text: "hello there" },
    ]);
    expect(transcripts.forNote(noteId)).toMatchObject([
      {
        recording: { id: recordingId, processing: "cloud" },
        transcript: { rev: 0, origin: "cloud_live", lastSeq: 2 },
      },
    ]);

    // The next run has none of the text in memory.
    await Effect.runPromise(first.shutdown());
    const second = makeService();
    second.setUser(ALICE);
    await until(() => server.streams.length === 2, "second stream");
    expect(server.streams[1]!.open.lastTranscriptSeq).toBe(2);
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

  it("RECORDING_ACCESS_DENIED: nothing more until the user changes", async () => {
    const { server } = harness;
    server.openAnswers.push({
      code: grpcStatus.PERMISSION_DENIED,
      reason: "RECORDING_ACCESS_DENIED",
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

  it("a full note: capture ends, the files stay, and no new stream", async () => {
    const { server } = harness;
    server.openAnswers.push({
      code: grpcStatus.FAILED_PRECONDITION,
      reason: "NOTE_RECORDING_DURATION_REACHED",
    });
    const service = makeService();
    service.setUser(ALICE);
    const recordingId = await start(service);
    capture.last.emit(1000);
    await until(() => service.current() === null, "capture end");
    await sleep(300);
    expect(server.streams).toHaveLength(1);
    expect(fs.existsSync(dir(recordingId))).toBe(true);
    expect(row(recordingId)?.audioState).toBe("on_device");
  });

  it("capture ends at the maximum of the server", async () => {
    const { server } = harness;
    server.options.maxEndSeq = 1000 / server.options.packetMs;
    const service = makeService();
    service.setUser(ALICE);
    const recordingId = await start(service);
    await until(() => server.streams.length === 1, "stream");
    await sleep(100);
    capture.last.emit(2000);
    await until(() => service.current() === null, "capture end");
    // Whole paddings of 480 ms.
    expect(row(recordingId)?.durationMs).toBe(960);
    await halfClosed();
    expectServerHas(recordingId, readTracks(recordingId));
  });

  it("all recordings of a note together have at most 4 h, also without a server", async () => {
    speechModel = LOCAL;
    const service = makeService();
    const noteId = await newNote();
    const earlier = (id: string, durationMs: number, audioState: string) =>
      database.db.insert(noteRecordings).values({
        id,
        noteId,
        processing: "cloud",
        startedAtMs: 1,
        durationMs,
        tracks: ["mic"],
        audioState,
      });
    await earlier("rec_uploaded", 3 * 60 * 60 * 1000, "uploaded");
    await earlier("rec_deleted", 60 * 60 * 1000 - 960, "deleted");
    const recordingId = await start(service, noteId);
    capture.last.emit(2000);
    await until(() => service.current() === null, "capture end");
    expect(row(recordingId)?.durationMs).toBe(960);

    const { length } = capture.sessions;
    const failure = await Effect.runPromise(Effect.flip(service.start(noteId)));
    expect(failure.failure).toEqual({ reason: "note_full" });
    expect(capture.sessions).toHaveLength(length);
    // Another note has its own 4 h.
    await start(service);
  });

  it("RECORDING_DELETED while recording: capture ends and the recording is deleted", async () => {
    const { server } = harness;
    const service = makeService();
    service.setUser(ALICE);
    const recordingId = await start(service);
    capture.last.emit(1000);
    await until(() => server.recording(recordingId) !== undefined, "open");
    server.lastStream.fail(grpcStatus.FAILED_PRECONDITION, "RECORDING_DELETED");
    await until(() => !fs.existsSync(dir(recordingId)), "deleted files");
    await until(() => row(recordingId) === undefined, "deleted row");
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

  const startFailure = async (service: NoteRecordingService, noteId: string) =>
    (await Effect.runPromise(Effect.flip(service.start(noteId)))).failure;

  it("needs the feature, a note, and one recording at a time", async () => {
    speechModel = LOCAL;
    const service = makeService();
    expect(await startFailure(service, "nt_missing")).toEqual({
      reason: "note_missing",
    });
    expect(capture.sessions).toEqual([]);
    const noteId = await newNote();
    await start(service, noteId);
    expect(await startFailure(service, noteId)).toEqual({
      reason: "already_recording",
    });
    await stop(service);
    enabled = false;
    expect(await startFailure(service, noteId)).toEqual({
      reason: "not_available",
    });
  });

  it("does not start when the selected speech model cannot be used, and uses no other one", async () => {
    const service = makeService();
    const noteId = await newNote();
    for (const [model, failure] of [
      // Nobody is signed in.
      [CLOUD, { reason: "speech_model_not_selected" }],
      [{ status: "not_selected" }, { reason: "speech_model_not_selected" }],
      [
        { status: "not_downloaded", name: "Model A" },
        { reason: "speech_model_not_downloaded", model: "Model A" },
      ],
      [
        { status: "local_models_unsupported" },
        { reason: "local_models_unsupported" },
      ],
    ] as const) {
      speechModel = model;
      expect(await startFailure(service, noteId)).toEqual(failure);
    }
    expect(capture.sessions).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it("says for the whole recording that the others are not in it", async () => {
    speechModel = LOCAL;
    const service = makeService({ askPermissions: Effect.succeed("denied") });
    const noteId = await newNote();
    await start(service, noteId);
    const { notices } = service.noteState(noteId);
    expect(notices).toEqual([{ kind: "no_system_audio", supported: true }]);
    expect(service.noteState(await newNote()).notices).toEqual([]);
    await stop(service);
    expect(service.noteState(noteId).notices).toEqual([]);
  });

  it("counts down to the end of a note in its last minutes, until the user closes it", async () => {
    speechModel = LOCAL;
    const service = makeService();
    const noteId = await newNote();
    await database.db.insert(noteRecordings).values({
      id: "rec_earlier",
      noteId,
      processing: "local",
      startedAtMs: 1,
      durationMs: MAX_NOTE_RECORDING_MS - 14 * 60_000 - 480,
      tracks: ["mic"],
      audioState: "deleted",
    });
    await start(service, noteId);
    const notices = () => service.noteState(noteId).notices;
    await until(() => notices().length === 1, "notice");
    expect(notices()).toMatchObject([{ kind: "time_left" }]);
    const leftMs = () => service.view()!.timeLeftMs!;
    expect(leftMs()).toBeLessThanOrEqual(14 * 60_000 + 480);
    capture.last.emit(2000);
    await until(() => leftMs() <= 14 * 60_000 - 1000, "less time");
    service.pause();
    await until(() => service.view()?.phase === "paused", "pause");
    const held = leftMs();
    await sleep(300);
    expect(leftMs()).toBe(held);
    service.closeNotice(noteId, "time_left");
    expect(notices()).toEqual([]);
  });

  it("a closed notice of lost system audio shows again at the next loss", async () => {
    speechModel = LOCAL;
    const service = makeService();
    const noteId = await newNote();
    await start(service, noteId);
    const notices = () => service.noteState(noteId).notices;
    const problem = { kind: "system_audio_unavailable" } as const;
    capture.last.systemAudio("unavailable");
    expect(service.view()?.problem).toBe(problem.kind);
    // The user closed its card; the note keeps it.
    service.closeCard(problem.kind);
    expect(service.view()?.problem).toBeNull();
    expect(notices()).toEqual([problem]);
    service.closeNotice(noteId, problem.kind);
    expect(notices()).toEqual([]);
    capture.last.systemAudio("ok");
    capture.last.systemAudio("unavailable");
    expect(notices()).toEqual([problem]);
    expect(service.view()?.problem).toBe(problem.kind);
    // The note has its own button, which also ends the sign on the pill.
    service.closeNotice(noteId, problem.kind);
    expect(service.view()?.problem).toBeNull();
  });

  it("a full disk ends the recording, and the note says it until the next one", async () => {
    speechModel = LOCAL;
    const service = makeService();
    const noteId = await newNote();
    const recordingId = await start(service, noteId);
    capture.last.emit(1000);
    await until(() => readTracks(recordingId).get("mic")!.length > 0, "audio");
    const full = vi
      .spyOn(RecordingFiles.prototype, "append")
      .mockImplementation(() => {
        throw Object.assign(new Error("no space"), { code: "ENOSPC" });
      });
    onTestFinished(() => full.mockRestore());
    capture.last.emit(1000);
    await until(() => service.current() === null, "capture end");
    // The audio until then stays.
    expect(row(recordingId)?.durationMs).toBeGreaterThanOrEqual(960);
    const stopped = [{ kind: "stopped", reason: "disk_full" }];
    expect(service.noteState(noteId).notices).toEqual(stopped);
    full.mockRestore();
    await start(service, noteId);
    expect(service.noteState(noteId).notices).toEqual([]);
  });

  it("tells where the upload of a recording is", async () => {
    const service = makeService();
    service.setUser(ALICE);
    const noteId = await newNote();
    const recordingId = await start(service, noteId);
    const upload = () => service.noteState(noteId).uploads[recordingId];
    capture.last.emit(1000);
    await until(() => harness.server.streams.length === 1, "stream");
    expect(upload()).toBe("sending");
    harness.proxy.refuse = true;
    harness.server.lastStream.fail(grpcStatus.UNAVAILABLE);
    await until(() => upload() === "waiting", "waiting");
    await stop(service);
    service.setUser(null);
    expect(upload()).toBe("sign_in");
    service.setUser(ALICE);
    expect(upload()).toBe("waiting");
  });

  it("a start that fails leaves nothing behind, also no new empty note", async () => {
    const service = makeService();
    service.setUser(ALICE);
    const { id: noteId } = await NotesService.getInstance().createNote({});
    const savedNotes = () => database.db.select().from(notes).all();
    const started = Effect.runPromise(Effect.flip(service.start(noteId)));
    await until(() => capture.sessions.length === 1, "session");
    capture.last.crash();
    expect(await started).toMatchObject({
      _tag: "NoteRecordingFailed",
      failure: { reason: "capture_failed" },
    });
    expect(service.status()).toEqual({
      recordingId: null,
      capture: null,
      recordings: [],
    });
    expect(rows()).toEqual([]);
    expect(savedNotes()).toEqual([]);

    // The next start saves the note.
    await start(service, noteId);
    expect(rows()).toMatchObject([{ noteId }]);
    expect(savedNotes()).toMatchObject([{ id: noteId, title: "" }]);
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
    const service = makeService({ askPermissions: Effect.succeed("denied") });
    service.setUser(ALICE);
    const changes: unknown[] = [];
    service.on("recording-started", (recording) =>
      changes.push(["started", recording]),
    );
    service.on("capture-ended", (recording) =>
      changes.push(["ended", recording]),
    );
    expect(service.view()).toBeNull();

    const noteId = await newNote();
    const recordingId = await start(service, noteId);
    expect(changes).toEqual([["started", { recordingId, noteId }]]);
    expect(service.current()).toEqual({ recordingId, noteId });
    capture.last.emit(1000, 0.4);
    await until(() => service.view()?.live === true, "live view");
    harness.server.lastStream.send({
      partial: { track: 1, startMs: 0, text: "hel" },
    });
    await until(() => service.view()?.partials.length === 1, "partial");
    expect(service.view()).toMatchObject({
      noteId,
      phase: "recording",
      problem: "no_system_audio",
      tracks: [{ track: "mic" }],
      partials: [{ track: "mic", text: "hel" }],
    });

    await stop(service);
    expect(changes).toEqual([
      ["started", { recordingId, noteId }],
      ["ended", { recordingId, noteId, processing: "cloud" }],
    ]);
    expect(service.current()).toBeNull();
    // The view of the ended recording stays until its audio is sent, but not
    // longer than some seconds.
    expect(service.shown()).toEqual({ recordingId, noteId, capturing: false });
    expect(service.view()).toMatchObject({ phase: "finishing", problem: null });
    const later = Date.now() + 10_001;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    expect(service.shown()).toBeNull();
    clock.mockRestore();
    harness.server.recording(recordingId).secured = true;
    await until(() => service.view() === null, "no view");
  });

  it("a user delete of the note stops capture, ends the upload, and removes folders and rows", async () => {
    await setAccount(ALICE);
    const { server } = harness;
    const service = makeService();
    service.setUser(ALICE);
    // As the Live layer subscribes.
    const notes = NotesService.getInstance();
    const onNoteDeleted = () => {
      Effect.runFork(service.deleteRemovedRecordings());
    };
    notes.on("note-deleted", onNoteDeleted);
    onTestFinished(() => {
      notes.off("note-deleted", onNoteDeleted);
    });
    const removed: NoteRecordingRef[] = [];
    service.on("recording-removed", (recording) => removed.push(recording));

    const noteId = await newNote();
    speechModel = LOCAL;
    const kept = await start(service, await newNote());
    await stop(service);
    const local = await start(service, noteId);
    capture.last.emit(500);
    await stop(service);
    speechModel = CLOUD;
    const cloud = await start(service, noteId);
    capture.last.emit(1000);
    await until(() => server.streams.length === 1, "stream");
    server.addSegment(cloud, {
      transcriptSeq: 1,
      track: 1,
      startMs: 0,
      text: "hello",
    });
    await until(() => transcripts.lastLiveSeq(cloud) === 1, "live text");

    await notes.deleteNote(noteId);
    await until(() => removed.length === 2, "removed recordings");
    expect(removed).toEqual(
      expect.arrayContaining([
        { recordingId: local, noteId },
        { recordingId: cloud, noteId },
      ]),
    );
    expect(capture.last.closed).toBe(true);
    expect(service.current()).toBeNull();
    expect(fs.existsSync(dir(local))).toBe(false);
    expect(fs.existsSync(dir(cloud))).toBe(false);
    expect(rows().map(({ id }) => id)).toEqual([kept]);
    expect(database.db.select().from(noteTranscripts).all()).toEqual([]);
    expect(database.db.select().from(noteTranscriptSegments).all()).toEqual([]);
    expect(fs.existsSync(dir(kept))).toBe(true);
    expect(service.status().recordings).toEqual([]);
    const calls = server.statusCalls.length;
    await sleep(200);
    expect(server.streams).toHaveLength(1);
    expect(server.statusCalls.length).toBe(calls);
  });

  describe("a delete of the note on another device", () => {
    const pullDelete = async (noteId: string) => {
      const fence = await beginUserSyncSession(ALICE);
      await applyPullPages(fence, [
        {
          collection: "note",
          items: [
            {
              collection: "note",
              syncId: noteId,
              syncVersion: 5,
              payload: null,
            },
          ],
          cursor: 5,
        },
      ]);
    };

    it("stops capture and removes folders and rows", async () => {
      await setAccount(ALICE);
      const service = makeService();
      service.setUser(ALICE);
      const noteId = await newNote();
      const kept = await start(service, await newNote());
      await stop(service);
      const cloud = await start(service, noteId);
      await stop(service);
      speechModel = LOCAL;
      const local = await start(service, noteId);
      capture.last.emit(500);

      await pullDelete(noteId);
      await Effect.runPromise(service.deleteRemovedRecordings());
      expect(capture.last.closed).toBe(true);
      expect(service.current()).toBeNull();
      expect(fs.existsSync(dir(cloud))).toBe(false);
      expect(fs.existsSync(dir(local))).toBe(false);
      expect(fs.existsSync(dir(kept))).toBe(true);
      expect(rows().map(({ id }) => id)).toEqual([kept]);
      expect(service.status().recordings).toMatchObject([
        { recordingId: kept },
      ]);
    });

    it("is finished at the next start, also when a folder could not be deleted before", async () => {
      await setAccount(ALICE);
      const first = makeService();
      first.setUser(ALICE);
      const noteId = await newNote();
      const stuck = await start(first, noteId);
      await stop(first);
      const other = await start(first, noteId);
      await stop(first);
      await pullDelete(noteId);

      const remove = vi
        .spyOn(RecordingFiles, "remove")
        .mockImplementationOnce(() => {
          throw new Error("busy");
        });
      await Effect.runPromise(first.deleteRemovedRecordings());
      remove.mockRestore();
      expect(rows().map(({ id }) => id)).toEqual([stuck]);
      expect(listNoteRecordings(noteId)).toEqual([]);
      expect(fs.existsSync(dir(other))).toBe(false);
      await Effect.runPromise(first.shutdown());

      const second = makeService();
      second.setUser(ALICE);
      expect(rows()).toEqual([]);
      expect(fs.existsSync(dir(stuck))).toBe(false);
      expect(second.status().recordings).toEqual([]);
    });
  });

  it("repairs the index at load", async () => {
    await setAccount(ALICE);
    const noteId = await newNote();
    const leave = (
      recordingId: string,
      recordingNoteId: string,
      mode: RecordingMode,
      endCapture = true,
    ) => {
      const files = RecordingFiles.create(harness.rootDir, mode, {
        ...testSpec(["mic"], recordingId),
        noteId: recordingNoteId,
      });
      files.append("mic", testPcm(1000, 1));
      if (endCapture) files.endCapture();
      files.close();
    };
    const indexRow = (id: string, audioState: string) => ({
      id,
      noteId,
      accountId: ALICE,
      processing: "local",
      startedAtMs: 1,
      tracks: ["mic" as const],
      audioState,
    });
    // A folder without a row: its note exists, or does not.
    leave("rec_note", noteId, localMode(ALICE));
    leave("rec_gone", "nt_gone", localMode(ALICE));
    leave("rec_other", "nt_gone", localMode(BOB));
    leave("rec_cloud", "nt_gone", cloudMode(ALICE));
    // The app ended during capture; one after its upload was done.
    leave("rec_crashed", noteId, localMode(ALICE), false);
    leave("rec_sent_crashed", noteId, cloudMode(ALICE), false);
    database.db
      .insert(noteRecordings)
      .values([
        indexRow("rec_crashed", "capturing"),
        indexRow("rec_lost", "on_device"),
        // The server has all audio of these.
        { ...indexRow("rec_sent", "sent"), processing: "cloud" },
        { ...indexRow("rec_sent_crashed", "sent"), processing: "cloud" },
      ])
      .run();

    const service = makeService();
    service.setUser(ALICE);
    const aligned = 1440 * 32;
    expect(rows()).toMatchObject([
      { id: "rec_crashed", audioState: "on_device", durationMs: 1440 },
      { id: "rec_lost", audioState: "deleted" },
      {
        id: "rec_note",
        noteId,
        accountId: ALICE,
        processing: "local",
        startedAtMs: testSpec().startedAtUnixMs,
        durationMs: 1440,
        tracks: ["mic"],
        audioState: "on_device",
      },
      { id: "rec_sent", audioState: "sent" },
      { id: "rec_sent_crashed", audioState: "sent", durationMs: 1440 },
    ]);
    await until(() => !fs.existsSync(dir("rec_gone")), "deleted folder");
    for (const kept of ["rec_note", "rec_other", "rec_cloud", "rec_crashed"]) {
      expect(fs.existsSync(dir(kept))).toBe(true);
    }
    expect(fs.statSync(path.join(dir("rec_crashed"), "mic.pcm")).size).toBe(
      aligned,
    );
    // Only the cloud folders are uploaded, by the upload rule.
    expect(
      service
        .status()
        .recordings.map(({ recordingId }) => recordingId)
        .sort(),
    ).toEqual(["rec_cloud", "rec_sent_crashed"]);
    await until(
      () => harness.server.streams.length > 1,
      "streams of the cloud folders",
    );
    expect(
      harness.server.streams.map(({ open }) => open.spec.recordingId).sort(),
    ).toEqual(["rec_cloud", "rec_sent_crashed"]);
  });

  it("at load, deletes the audio that was kept long enough, of every owner", async () => {
    await setAccount(ALICE);
    const noteId = await newNote();
    const leave = (id: string, owner: string, audioDeleteAfterMs: number) => {
      const files = RecordingFiles.create(harness.rootDir, localMode(owner), {
        ...testSpec(["mic"], id),
        noteId,
      });
      files.append("mic", testPcm(1000, 1));
      files.endCapture();
      files.close();
      database.db
        .insert(noteRecordings)
        .values({
          id,
          noteId,
          accountId: owner,
          processing: "local",
          startedAtMs: 1,
          tracks: ["mic"],
          audioState: "on_device",
          audioDeleteAfterMs,
        })
        .run();
    };
    const transcript = (recordingId: string, state: string) =>
      database.db
        .insert(noteTranscripts)
        .values({ recordingId, rev: 1, origin: "local", state, updatedAtMs: 1 })
        .run();
    leave("rec_due", ALICE, Date.now() - 1);
    transcript("rec_due", "waiting_model");
    leave("rec_due_final", BOB, Date.now() - 1);
    transcript("rec_due_final", "final");
    leave("rec_kept", ALICE, Date.now() + DAY_MS);
    transcript("rec_kept", "waiting_model");

    const service = makeService();
    const deleted: string[] = [];
    service.on("audio-deleted", ({ recordingId }) => deleted.push(recordingId));
    service.setUser(ALICE);
    expect(deleted.sort()).toEqual(["rec_due", "rec_due_final"]);
    expect(fs.readdirSync(harness.rootDir)).toEqual(["rec_kept"]);
    expect(rows().map(({ id, audioState }) => ({ id, audioState }))).toEqual([
      { id: "rec_due", audioState: "deleted" },
      { id: "rec_due_final", audioState: "deleted" },
      { id: "rec_kept", audioState: "on_device" },
    ]);
    // Without the audio, a transcript that is not final cannot be made.
    expect(
      database.db
        .select()
        .from(noteTranscripts)
        .orderBy(noteTranscripts.recordingId)
        .all()
        .map(({ state, errorCode }) => ({ state, errorCode })),
    ).toEqual([
      { state: "failed", errorCode: "audio_missing" },
      { state: "final", errorCode: null },
      { state: "waiting_model", errorCode: null },
    ]);
  });
});
