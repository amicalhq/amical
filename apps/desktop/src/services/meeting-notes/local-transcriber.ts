import {
  saveLocalTranscriptStep,
  type LocalTranscriptError,
  type ProcessedMs,
} from "../../db/note-transcripts";
import { logger } from "../../main/logger";
import type { TranscriptionOutput } from "../../pipeline/core/pipeline-types";
import type { TranscribeWindowContext } from "../../pipeline/providers/transcription/whisper-provider";
import type { RecordingFiles } from "../note-recording/recording-files";
import { PCM_BYTES_PER_MS, type NoteTrack } from "../note-recording/types";
import {
  FRAME_MS,
  FRAME_SAMPLES,
  isDecodeSlow,
  NOTE_VAD_BATCH_FRAMES,
  planWindows,
  windowCapMs,
} from "./window-planner";

// The audio that is in memory at one time, per track.
const READ_MS = 60_000;
// Tracks take turns in pieces of this length, so that text comes in time order.
const PIECE_MS = 5 * 60_000;
const BUSY_WAIT_MS = 500;
// The decodes that the speed of a model is the average of.
const SPEED_SAMPLES = 8;
const TRACK_ORDER: NoteTrack[] = ["mic", "system"];

/** The speech engine of the app, as far as a note transcript needs it. */
export interface NoteSpeechEngine {
  /** The model that decodes a window now; null = no model can be used. */
  noteSpeechModelId(): Promise<string | null>;
  /** Waits while a dictation is active, then decodes. */
  transcribeNoteWindow(
    audio: Float32Array,
    context: TranscribeWindowContext,
  ): Promise<TranscriptionOutput & { modelId: string }>;
  /** Scores NOTE_VAD_BATCH_FRAMES frames at most; "busy" during a dictation. */
  scoreNoteFrames(frames: Float32Array[]): Promise<number[] | "busy">;
}

/** Decode time / audio time per model: a moving average on this device. */
export class DecodeSpeed {
  private readonly decodes = new Map<
    string,
    { audioMs: number; decodeMs: number }[]
  >();

  /** null = not measured yet. */
  factor(modelId: string): number | null {
    const decodes = this.decodes.get(modelId);
    if (!decodes?.length) return null;
    const sum = (key: "audioMs" | "decodeMs") =>
      decodes.reduce((total, decode) => total + decode[key], 0);
    return sum("decodeMs") / sum("audioMs");
  }

  record(modelId: string, audioMs: number, decodeMs: number): void {
    // The first decode of a model can include the time to load it.
    const decodes = this.decodes.get(modelId);
    if (!decodes) {
      this.decodes.set(modelId, []);
      return;
    }
    decodes.push({ audioMs, decodeMs });
    this.decodes.set(modelId, decodes.slice(-SPEED_SAMPLES));
  }
}

export interface LocalTranscriptRun {
  recordingId: string;
  /** Throws when the audio is not on the device. */
  openFiles: () => RecordingFiles;
  /** The audio per track that an earlier run has done. */
  processedMs: ProcessedMs;
  engine: NoteSpeechEngine;
  speed: DecodeSpeed;
  /** Asked at each window border. */
  shouldStop: () => boolean;
  /** After each step that is saved; slow = dictation can wait for a decode. */
  onStep: (slow: boolean) => void;
  busyWaitMs?: number;
}

export type LocalTranscriptRunResult =
  | "done"
  /** Stopped at a window border, or the transcript row is gone. */
  | "stopped"
  | "waiting_model"
  | { failed: LocalTranscriptError };

const STOPPED = Symbol("stopped");
const NO_MODEL = Symbol("no model");

/**
 * Makes the transcript of one local recording from where an earlier run
 * ended: cuts each track into windows at pauses, decodes one window per
 * engine call, and saves each window as one segment.
 */
export async function runLocalTranscript(
  run: LocalTranscriptRun,
): Promise<LocalTranscriptRunResult> {
  let files: RecordingFiles;
  try {
    files = run.openFiles();
  } catch (error) {
    logger.noteRecording.warn("Cannot open the audio of a note recording", {
      recordingId: run.recordingId,
      error,
    });
    return { failed: "audio_missing" };
  }
  const startedAt = performance.now();
  const transcriber = new LocalTranscriber(run, files);
  try {
    await transcriber.run();
    transcriber.logRun(performance.now() - startedAt);
    return "done";
  } catch (error) {
    if (error === STOPPED || run.shouldStop()) return "stopped";
    if (error === NO_MODEL) return "waiting_model";
    logger.noteRecording.error("Note transcript failed", {
      recordingId: run.recordingId,
      error,
    });
    if (error instanceof AudioReadFailed) return { failed: "audio_missing" };
    // The model was deleted during the run: not an error of the model.
    if ((await run.engine.noteSpeechModelId()) === null) return "waiting_model";
    return { failed: "model_failed" };
  } finally {
    files.close();
  }
}

class AudioReadFailed extends Error {}

class LocalTranscriber {
  private readonly tracks: NoteTrack[];
  private readonly trackMs: number;
  private readonly processedMs: ProcessedMs;
  /** The text of the last window per track, for the next window. */
  private readonly previousText = new Map<NoteTrack, string>();
  private readonly modelIds = new Set<string>();
  private decodedMs = 0;
  private decodeMs = 0;

  constructor(
    private readonly options: LocalTranscriptRun,
    private readonly files: RecordingFiles,
  ) {
    this.tracks = TRACK_ORDER.filter((track) =>
      files.spec.tracks.includes(track),
    );
    // Whole frames only. The end of a capture is on the frame grid.
    const bytes = files.captureEndBytes ?? 0;
    this.trackMs = Math.floor(bytes / PCM_BYTES_PER_MS / FRAME_MS) * FRAME_MS;
    this.processedMs = { ...options.processedMs };
  }

  async run(): Promise<void> {
    for (let pieceEnd = PIECE_MS; ; pieceEnd += PIECE_MS) {
      const end = Math.min(pieceEnd, this.trackMs);
      for (const track of this.tracks) await this.advance(track, end);
      if (end === this.trackMs) return;
    }
  }

  logRun(wallMs: number): void {
    const { decodedMs, decodeMs } = this;
    logger.noteRecording.info("Note transcript made", {
      recordingId: this.options.recordingId,
      modelIds: [...this.modelIds],
      audioMs: this.trackMs * this.tracks.length,
      decodedAudioMs: decodedMs,
      decodeMs: Math.round(decodeMs),
      wallMs: Math.round(wallMs),
      averageFactor: decodedMs > 0 ? round3(decodeMs / decodedMs) : null,
    });
  }

  /** Works on one track until its position is at untilMs or after it. */
  private async advance(track: NoteTrack, untilMs: number): Promise<void> {
    // The audio from the position of the track on, with its scores.
    let samples: Float32Array = new Float32Array(0);
    const probabilities: number[] = [];
    while (this.position(track) < untilMs) {
      const position = this.position(track);
      const haveMs = probabilities.length * FRAME_MS;
      const readMs = Math.min(READ_MS, this.trackMs - position) - haveMs;
      if (readMs > 0) {
        const added = await this.read(track, position + haveMs, readMs);
        samples = concat(samples, added);
        probabilities.push(...(await this.score(added)));
      }
      const final = position + probabilities.length * FRAME_MS >= this.trackMs;

      this.checkStop();
      const modelId = await this.options.engine.noteSpeechModelId();
      if (modelId === null) throw NO_MODEL;
      const factor = this.options.speed.factor(modelId);
      const plan = planWindows(probabilities, {
        capMs: windowCapMs(factor),
        final,
      });
      const window = plan.windows[0];
      const doneMs = window ? window.endMs : plan.consumedMs;
      const segment = window
        ? await this.decode(
            track,
            samples.subarray(
              (window.startMs / FRAME_MS) * FRAME_SAMPLES,
              (window.endMs / FRAME_MS) * FRAME_SAMPLES,
            ),
            position + window.startMs,
            position + window.endMs,
          )
        : null;
      this.checkStop();
      this.processedMs[track] = position + doneMs;
      const saved = saveLocalTranscriptStep(
        this.options.recordingId,
        this.processedMs,
        segment,
      );
      if (!saved) throw STOPPED;
      this.options.onStep(isDecodeSlow(factor));
      samples = samples.subarray((doneMs / FRAME_MS) * FRAME_SAMPLES);
      probabilities.splice(0, doneMs / FRAME_MS);
    }
  }

  private position(track: NoteTrack): number {
    return this.processedMs[track] ?? 0;
  }

  private checkStop(): void {
    if (this.options.shouldStop()) throw STOPPED;
  }

  private async read(
    track: NoteTrack,
    offsetMs: number,
    lengthMs: number,
  ): Promise<Float32Array> {
    let pcm: Buffer;
    try {
      pcm = await this.files.read(
        track,
        offsetMs * PCM_BYTES_PER_MS,
        lengthMs * PCM_BYTES_PER_MS,
      );
    } catch (error) {
      throw new AudioReadFailed(String(error));
    }
    const pcm16 = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
    return Float32Array.from(pcm16, (sample) => sample / 32768);
  }

  /** One probability per frame. Waits while a dictation uses the VAD. */
  private async score(samples: Float32Array): Promise<number[]> {
    const frames: Float32Array[] = [];
    for (let start = 0; start < samples.length; start += FRAME_SAMPLES) {
      frames.push(samples.subarray(start, start + FRAME_SAMPLES));
    }
    const probabilities: number[] = [];
    while (probabilities.length < frames.length) {
      this.checkStop();
      const scores = await this.options.engine.scoreNoteFrames(
        frames.slice(
          probabilities.length,
          probabilities.length + NOTE_VAD_BATCH_FRAMES,
        ),
      );
      if (scores === "busy") {
        await sleep(this.options.busyWaitMs ?? BUSY_WAIT_MS);
      } else {
        probabilities.push(...scores);
      }
    }
    return probabilities;
  }

  /** The segment of one window; null when the window has no text. */
  private async decode(
    track: NoteTrack,
    audio: Float32Array,
    startMs: number,
    endMs: number,
  ) {
    const { engine, speed, recordingId } = this.options;
    const { languages, vocabulary } = this.files.spec;
    const decodeStartedAt = performance.now();
    const result = await engine.transcribeNoteWindow(audio, {
      languages,
      vocabulary,
      previousText: this.previousText.get(track),
    });
    const decodeMs = performance.now() - decodeStartedAt;
    const audioMs = endMs - startMs;
    const { modelId } = result;
    speed.record(modelId, audioMs, decodeMs);
    this.modelIds.add(modelId);
    this.decodedMs += audioMs;
    this.decodeMs += decodeMs;
    const factor = speed.factor(modelId);
    logger.noteRecording.info("Note window decoded", {
      recordingId,
      track,
      modelId,
      audioMs,
      decodeMs: Math.round(decodeMs),
      factor: factor === null ? null : round3(factor),
    });

    const text = result.text.trim();
    // Text that can be invented must not lead the next windows.
    if (text && !result.filtered && !repeatsPhrase(text)) {
      this.previousText.set(track, text);
    } else {
      this.previousText.delete(track);
    }
    if (!text) return null;
    return {
      track,
      startMs,
      endMs,
      text,
      language: result.detectedLanguage ?? null,
      engine: modelId,
    };
  }
}

/** The text has one phrase 3 times or more, one after the other. */
function repeatsPhrase(text: string): boolean {
  const letters = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return /(.{3,}?)\1{2,}/u.test(letters);
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function concat(a: Float32Array, b: Float32Array): Float32Array {
  const joined = new Float32Array(a.length + b.length);
  joined.set(a);
  joined.set(b, a.length);
  return joined;
}
