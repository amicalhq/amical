import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createNote } from "../../../src/db/notes";
import {
  noteRecordings,
  noteTranscripts,
  noteTranscriptSegments,
} from "../../../src/db/schema";
import { pauseSyncSession } from "../../../src/db/sync";
import type { NoteSpeechEngine } from "../../../src/services/meeting-notes/local-transcriber";
import { NoteTranscriptStore } from "../../../src/services/meeting-notes/transcript-store";
import { NoteTranscriptionService } from "../../../src/services/meeting-notes/transcription-service";
import { RecordingFiles } from "../../../src/services/note-recording/recording-files";
import type { NoteTrack } from "../../../src/services/note-recording/types";
import { createTestDatabase, type TestDatabase } from "../../helpers/test-db";
import { setTestDatabase } from "../../setup";
import { localMode, testSpec, until } from "../note-recording/harness";

const DAY_MS = 24 * 60 * 60 * 1000;
const PAD_MS = 192;

type Part = [speech: boolean, ms: number];
const SPEECH = true;
const QUIET = false;

/** 16 kHz PCM16: speech is loud, the rest is silence. */
function pcm(parts: Part[]): Buffer {
  return Buffer.concat(
    parts.map(([speech, ms]) => {
      const part = Buffer.alloc(ms * 32);
      if (speech) {
        for (let offset = 0; offset < part.length; offset += 2) {
          part.writeInt16LE(8000, offset);
        }
      }
      return part;
    }),
  );
}

/** Finds speech by loudness, and gives a text per window. */
class FakeEngine implements NoteSpeechEngine {
  modelId: string | null = "whisper-base";
  /** The decode with this number fails once. */
  failAtDecode: number | null = null;
  readonly decodes: { ms: number; previousText?: string }[] = [];

  async noteSpeechModelId() {
    return this.modelId;
  }

  async scoreNoteFrames(frames: Float32Array[]) {
    return frames.map((frame) => (Math.abs(frame[0]!) > 0.1 ? 0.9 : 0));
  }

  async transcribeNoteWindow(
    audio: Float32Array,
    { previousText }: { previousText?: string },
  ) {
    if (this.decodes.length + 1 === this.failAtDecode) {
      this.failAtDecode = null;
      throw new Error("decode failed");
    }
    this.decodes.push({ ms: audio.length / 16, previousText });
    return {
      text: ` text ${this.decodes.length}`,
      detectedLanguage: "en",
      modelId: this.modelId!,
    };
  }
}

describe("note transcription service", () => {
  let database: TestDatabase;
  let rootDir: string;
  let store: NoteTranscriptStore;
  let engine: FakeEngine;
  let service: NoteTranscriptionService;
  let noteId: string;

  beforeEach(async () => {
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "note-transcription-"));
    store = new NoteTranscriptStore();
    engine = new FakeEngine();
    service = new NoteTranscriptionService({ engine, store, rootDir });
    noteId = (await createNote({ title: "Meeting" })).id;
  });
  afterEach(async () => {
    service.close();
    store.close();
    await database.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  /** A local recording whose capture ended, as the recording service leaves it. */
  const record = (
    recordingId: string,
    audio: Partial<Record<NoteTrack, Part[]>>,
    startedAtMs = 1_700_000_000_000,
  ) => {
    const tracks = Object.keys(audio) as NoteTrack[];
    const files = RecordingFiles.create(rootDir, localMode(null), {
      ...testSpec(tracks, recordingId),
      noteId,
    });
    for (const track of tracks) files.append(track, pcm(audio[track]!));
    files.endCapture();
    files.close();
    database.db
      .insert(noteRecordings)
      .values({
        id: recordingId,
        noteId,
        processing: "local",
        startedAtMs,
        durationMs: files.captureEndBytes! / 32,
        tracks,
        audioState: "on_device",
        audioDeleteAfterMs: Date.now() + 30 * DAY_MS,
      })
      .run();
  };
  const transcript = (recordingId = "rec_a") =>
    database.db
      .select()
      .from(noteTranscripts)
      .all()
      .find((row) => row.recordingId === recordingId);
  const segments = () =>
    database.db
      .select()
      .from(noteTranscriptSegments)
      .orderBy(noteTranscriptSegments.seq)
      .all();
  const untilState = (state: string, recordingId = "rec_a") =>
    until(() => transcript(recordingId)?.state === state, state);
  const recording = () => database.db.select().from(noteRecordings).get()!;

  it("makes the transcript of a recording that has none: one segment per window, in time order over the tracks", async () => {
    record("rec_a", {
      mic: [
        [SPEECH, 4800],
        [QUIET, 310_080],
        [SPEECH, 4800],
        [QUIET, 9600],
      ],
      system: [
        [QUIET, 9600],
        [SPEECH, 4800],
        [QUIET, 314_880],
      ],
    });
    service.scan();
    await untilState("final");

    // The times are the borders of the windows on the recording timeline.
    expect(
      segments().map(({ seq, track, startMs, endMs, text, engine }) => ({
        seq,
        track,
        startMs,
        endMs,
        text,
        engine,
      })),
    ).toEqual([
      {
        seq: 1,
        track: "mic",
        startMs: 0,
        endMs: 4800 + PAD_MS,
        text: "text 1",
        engine: "whisper-base",
      },
      // The first 5 minutes of the other track come before minute 6.
      {
        seq: 2,
        track: "system",
        startMs: 9600 - PAD_MS,
        endMs: 14_400 + PAD_MS,
        text: "text 2",
        engine: "whisper-base",
      },
      {
        seq: 3,
        track: "mic",
        startMs: 314_880 - PAD_MS,
        endMs: 319_680 + PAD_MS,
        text: "text 3",
        engine: "whisper-base",
      },
    ]);
    expect(engine.decodes.map(({ ms }) => ms)).toEqual([
      4800 + PAD_MS,
      4800 + 2 * PAD_MS,
      4800 + 2 * PAD_MS,
    ]);
    // Text of a track leads the next window of that track only.
    expect(engine.decodes.map(({ previousText }) => previousText)).toEqual([
      undefined,
      undefined,
      "text 1",
    ]);
    expect(transcript()).toMatchObject({
      rev: 1,
      origin: "local",
      outcome: "ok",
      language: "en",
      engines: ["whisper-base"],
      processedMs: { mic: 329_280, system: 329_280 },
    });
    expect(store.forNote(noteId)[0]!.transcript).toMatchObject({
      rev: 1,
      state: "final",
      lastSeq: 3,
    });
  });

  it("gives the outcome, and moves the date after which the audio is deleted", async () => {
    const minute: Part[] = new Array<Part[]>(8)
      .fill([
        [SPEECH, 8000],
        [QUIET, 960],
      ])
      .flat();
    record("rec_a", { mic: minute });
    expect(recording().audioDeleteAfterMs).toBeGreaterThan(
      Date.now() + 29 * DAY_MS,
    );
    service.ensure("rec_a");
    await untilState("final");
    expect(transcript()!.outcome).toBe("ok");
    expect(segments()).toHaveLength(8);
    const deleteAfterMs = recording().audioDeleteAfterMs!;
    expect(deleteAfterMs).toBeGreaterThan(Date.now() + 6 * DAY_MS);
    expect(deleteAfterMs).toBeLessThanOrEqual(Date.now() + 7 * DAY_MS);
  });

  it("ends with no speech when no window has text, without a decode", async () => {
    record("rec_a", { mic: [[QUIET, 96_000]], system: [[QUIET, 96_000]] });
    service.ensure("rec_a");
    await untilState("final");
    expect(transcript()).toMatchObject({ outcome: "no_speech", engines: [] });
    expect(engine.decodes).toEqual([]);
  });

  it("continues a run that stopped at the audio that is not done", async () => {
    record("rec_a", {
      mic: [
        [SPEECH, 4800],
        [QUIET, 4800],
        [SPEECH, 4800],
        [QUIET, 4800],
      ],
    });
    database.db
      .insert(noteTranscripts)
      .values({
        recordingId: "rec_a",
        rev: 1,
        origin: "local",
        state: "running",
        engines: ["whisper-tiny"],
        processedMs: { mic: 4992 },
        updatedAtMs: 1,
      })
      .run();
    database.db
      .insert(noteTranscriptSegments)
      .values({
        recordingId: "rec_a",
        rev: 1,
        seq: 1,
        track: "mic",
        startMs: 0,
        endMs: 4992,
        text: "before",
      })
      .run();

    service.scan();
    await untilState("final");
    expect(engine.decodes).toHaveLength(1);
    expect(
      segments().map(({ seq, startMs, text }) => ({ seq, startMs, text })),
    ).toEqual([
      { seq: 1, startMs: 0, text: "before" },
      { seq: 2, startMs: 9600 - PAD_MS, text: "text 1" },
    ]);
    expect(transcript()!.engines).toEqual(["whisper-tiny", "whisper-base"]);
  });

  it("waits for a speech model, and starts when the model is there", async () => {
    record("rec_a", {
      mic: [
        [SPEECH, 4800],
        [QUIET, 4800],
      ],
    });
    engine.modelId = null;
    service.scan();
    await untilState("waiting_model");
    expect(engine.decodes).toEqual([]);

    // The model service says that a model was downloaded or selected.
    engine.modelId = "parakeet-tdt-0.6b-v3";
    service.scan();
    await untilState("final");
    expect(segments().map(({ engine }) => engine)).toEqual([
      "parakeet-tdt-0.6b-v3",
    ]);
  });

  it("a failed transcript waits for a retry, which continues it", async () => {
    record("rec_a", {
      mic: [
        [SPEECH, 4800],
        [QUIET, 4800],
        [SPEECH, 4800],
        [QUIET, 4800],
      ],
    });
    engine.failAtDecode = 2;
    service.ensure("rec_a");
    await untilState("failed");
    expect(transcript()).toMatchObject({
      errorCode: "model_failed",
      processedMs: { mic: 4992 },
    });

    service.scan();
    expect(transcript()!.state).toBe("failed");
    service.retry("rec_a");
    await untilState("final");
    expect(transcript()!.errorCode).toBeNull();
    expect(segments().map(({ startMs }) => startMs)).toEqual([
      0,
      9600 - PAD_MS,
    ]);
  });

  it("works on one recording at a time, the oldest first", async () => {
    const speech: Part[] = [
      [SPEECH, 4800],
      [QUIET, 4800],
    ];
    record("rec_new", { mic: speech }, 2000);
    record("rec_old", { mic: speech }, 1000);
    service.scan();
    await untilState("final", "rec_old");
    await untilState("final", "rec_new");
    const texts = new Map(
      segments().map(({ recordingId, text }) => [recordingId, text]),
    );
    expect(texts.get("rec_old")).toBe("text 1");
    expect(texts.get("rec_new")).toBe("text 2");
  });
});
