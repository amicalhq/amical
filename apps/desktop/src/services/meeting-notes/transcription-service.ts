import { Effect, Layer, Scope } from "effect";
import {
  getNoteRecording,
  listLocalRecordingsOnDevice,
} from "../../db/note-recordings";
import {
  finishLocalTranscript,
  getLocalTranscript,
  insertLocalTranscript,
  localTranscriptSpeech,
  setLocalTranscriptState,
  type LocalTranscriptError,
  type LocalTranscriptOutcome,
  type LocalTranscriptState,
} from "../../db/note-transcripts";
import { logger } from "../../main/logger";
import { up } from "../../main/runtime/layer-helpers";
import {
  AppScopeTag,
  AuthServiceTag,
  ModelServiceTag,
  NoteRecordingServiceTag,
  NoteTranscriptionServiceTag,
  NoteTranscriptStoreTag,
  TranscriptionServiceTag,
} from "../../main/runtime/tags";
import {
  noteRecordingsDir,
  RecordingFiles,
} from "../note-recording/recording-files";
import type { NoteRecordingRef } from "../note-recording/service";
import NotesService, { type NoteDeleted } from "../notes-service";
import {
  DecodeSpeed,
  runLocalTranscript,
  type NoteSpeechEngine,
} from "./local-transcriber";
import type { NoteTranscriptStore } from "./transcript-store";

const DAY_MS = 24 * 60 * 60 * 1000;
// The audio stays this long after its transcript is final.
const AUDIO_KEPT_AFTER_TRANSCRIPT_MS = 7 * DAY_MS;
// With less time of speech than this, a recording is too short for a summary.
const TOO_SHORT_SPEECH_MS = 60_000;

export interface NoteTranscriptionServiceOptions {
  engine: NoteSpeechEngine;
  store: Pick<NoteTranscriptStore, "localStepSaved" | "localStateChanged">;
  /** The folder of the recordings. */
  rootDir: string;
  busyWaitMs?: number;
}

interface Job {
  recordingId: string;
  noteId: string;
  startedAtMs: number;
  /** Set to end the run at the next window border. */
  stopped: boolean;
}

/**
 * Makes the transcript of each local recording on this device, one recording
 * at a time, oldest first. The job belongs to the recording: its row in
 * note_transcripts holds the state and where a run that stopped continues.
 */
export class NoteTranscriptionService {
  private readonly queue: Job[] = [];
  private running: Job | null = null;
  private readonly speed = new DecodeSpeed();
  private closed = false;

  constructor(private readonly options: NoteTranscriptionServiceOptions) {}

  static readonly Live: Layer.Layer<
    NoteTranscriptionServiceTag,
    never,
    | TranscriptionServiceTag
    | ModelServiceTag
    | AuthServiceTag
    | NoteRecordingServiceTag
    | NoteTranscriptStoreTag
    | AppScopeTag
  > = Layer.effect(
    NoteTranscriptionServiceTag,
    Effect.gen(function* () {
      const engine = yield* TranscriptionServiceTag;
      const modelService = yield* ModelServiceTag;
      const authService = yield* AuthServiceTag;
      const recordingService = yield* NoteRecordingServiceTag;
      const store = yield* NoteTranscriptStoreTag;
      const appScope = yield* AppScopeTag;

      const service = new NoteTranscriptionService({
        engine,
        store,
        rootDir: noteRecordingsDir(),
      });

      const notesService = NotesService.getInstance();
      // The folders are known only after the recording service loaded them.
      const scan = () => {
        if (recordingService?.isLoaded) service.scan();
      };
      const onSelectionChanged = (
        _oldModelId: string | null,
        _newModelId: string | null,
        _reason: string,
        modelType: string,
      ) => {
        if (modelType === "speech") scan();
      };
      const onCaptureEnded = ({ recordingId }: NoteRecordingRef) =>
        service.ensure(recordingId);
      const onRemoved = ({ recordingId }: NoteRecordingRef) =>
        service.drop(recordingId);
      const onNoteDeleted = ({ recordingIds }: NoteDeleted) =>
        recordingIds.forEach((recordingId) => service.drop(recordingId));
      recordingService?.on("loaded", scan);
      recordingService?.on("capture-ended", onCaptureEnded);
      recordingService?.on("recording-removed", onRemoved);
      recordingService?.on("audio-deleted", onRemoved);
      notesService.on("note-deleted", onNoteDeleted);
      modelService.on("download-complete", scan);
      modelService.on("selection-changed", onSelectionChanged);
      authService.on("authenticated", scan);
      yield* Scope.addFinalizer(
        appScope,
        Effect.sync(() => {
          recordingService?.off("loaded", scan);
          recordingService?.off("capture-ended", onCaptureEnded);
          recordingService?.off("recording-removed", onRemoved);
          recordingService?.off("audio-deleted", onRemoved);
          notesService.off("note-deleted", onNoteDeleted);
          modelService.off("download-complete", scan);
          modelService.off("selection-changed", onSelectionChanged);
          authService.off("authenticated", scan);
          service.close();
        }),
      );
      scan();
      logger.main.info("Note transcription service initialized");
      up("noteTranscriptionService");
      return service;
    }),
  );

  /**
   * Puts every local recording of this owner that still needs its transcript
   * in the queue: at app start, at sign-in, and when a speech model can be
   * there. A failed transcript waits for retry().
   */
  scan(): void {
    for (const { id } of listLocalRecordingsOnDevice()) this.ensure(id);
  }

  /**
   * Makes sure that the transcript of a local recording gets made. Does
   * nothing when it is final, failed, or in the queue already.
   */
  ensure(recordingId: string): void {
    if (this.closed) return;
    const recording = transcribable(recordingId);
    if (!recording) return;
    const { noteId, startedAtMs } = recording;
    const transcript = getLocalTranscript(recordingId);
    if (transcript?.state === "final" || transcript?.state === "failed") return;
    if (!transcript) {
      insertLocalTranscript(recordingId);
      this.options.store.localStateChanged(noteId, recordingId);
    }
    const queued =
      this.running?.recordingId === recordingId ||
      this.queue.some((job) => job.recordingId === recordingId);
    if (queued) return;
    this.queue.push({ recordingId, noteId, startedAtMs, stopped: false });
    this.queue.sort((a, b) => a.startedAtMs - b.startedAtMs);
    this.next();
  }

  /** "Try again" on a failed transcript: goes on where the run stopped. */
  retry(recordingId: string): void {
    const recording = transcribable(recordingId);
    if (!recording) return;
    if (getLocalTranscript(recordingId)?.state !== "failed") return;
    this.setState(recording.noteId, recordingId, "running");
    this.ensure(recordingId);
  }

  /** The recording is gone: its run ends at the next window border. */
  drop(recordingId: string): void {
    const index = this.queue.findIndex(
      (job) => job.recordingId === recordingId,
    );
    if (index >= 0) this.queue.splice(index, 1);
    if (this.running?.recordingId === recordingId) this.running.stopped = true;
  }

  /** The app ends. A run that is open continues in the next run of the app. */
  close(): void {
    this.closed = true;
    this.queue.length = 0;
    if (this.running) this.running.stopped = true;
  }

  private next(): void {
    if (this.running || this.closed) return;
    const job = this.queue.shift();
    if (!job) return;
    this.running = job;
    void this.run(job)
      .catch((error) =>
        logger.noteRecording.error("Note transcript job failed", {
          recordingId: job.recordingId,
          error,
        }),
      )
      .finally(() => {
        this.running = null;
        this.next();
      });
  }

  private async run(job: Job): Promise<void> {
    const { engine, store, rootDir, busyWaitMs } = this.options;
    const { recordingId, noteId } = job;
    // Also true after a sign-out: the recording of another owner is not seen.
    const shouldStop = () => job.stopped || !transcribable(recordingId);
    const modelId = await engine.noteSpeechModelId();
    if (shouldStop()) return;
    if (modelId === null) {
      this.setState(noteId, recordingId, "waiting_model");
      return;
    }
    this.setState(noteId, recordingId, "running");
    const result = await runLocalTranscript({
      recordingId,
      openFiles: () => RecordingFiles.open(rootDir, recordingId),
      processedMs: getLocalTranscript(recordingId)?.processedMs ?? {},
      engine,
      speed: this.speed,
      shouldStop,
      onStep: (dictationSlow) =>
        store.localStepSaved({ noteId, recordingId, dictationSlow }),
      busyWaitMs,
    });
    if (result === "stopped" || shouldStop()) return;
    if (result === "waiting_model") {
      this.setState(noteId, recordingId, "waiting_model");
    } else if (result === "done") {
      const finished = finishLocalTranscript(
        recordingId,
        transcriptResult(recordingId),
        Date.now() + AUDIO_KEPT_AFTER_TRANSCRIPT_MS,
      );
      if (finished) store.localStateChanged(noteId, recordingId);
    } else {
      this.setState(noteId, recordingId, "failed", result.failed);
    }
  }

  private setState(
    noteId: string,
    recordingId: string,
    state: LocalTranscriptState,
    errorCode: LocalTranscriptError | null = null,
  ): void {
    if (setLocalTranscriptState(recordingId, state, errorCode)) {
      this.options.store.localStateChanged(noteId, recordingId);
    }
  }
}

/** A local recording that this owner sees, with its audio on the device. */
function transcribable(recordingId: string) {
  const recording = getNoteRecording(recordingId);
  const usable =
    recording?.processing === "local" && recording.audioState === "on_device";
  return usable ? recording : null;
}

function transcriptResult(recordingId: string): {
  outcome: LocalTranscriptOutcome;
  language: string | null;
} {
  const speech = localTranscriptSpeech(recordingId);
  const speechMs = speech.reduce((sum, { ms }) => sum + ms, 0);
  // The language with the most audio; the engine does not always give one.
  const [main] = speech
    .filter(({ language }) => language !== null)
    .sort((a, b) => b.ms - a.ms);
  return {
    outcome:
      speech.length === 0
        ? "no_speech"
        : speechMs < TOO_SHORT_SPEECH_MS
          ? "too_short"
          : "ok",
    language: main?.language ?? null,
  };
}
