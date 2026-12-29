import { EventEmitter } from "node:events";
import { systemPreferences } from "electron";
import { Data, Effect, Exit, Fiber, Layer, Scope } from "effect";
import { createEntityId } from "@amical/types";
import {
  allNoteRecordings,
  deleteNoteRecording,
  insertNoteRecording,
  listNoteRecordings,
  listNoteRecordingsWithDueAudio,
  listRemovedNoteRecordings,
  markNoteRecordingSent,
  saveNoteRecordingTextGap,
  setNoteRecordingAudioDeleted,
  setNoteRecordingAudioState,
  setNoteRecordingCaptureEnded,
  type RecordingAudioState,
  type RecordingProcessing,
} from "../../db/note-recordings";
import { noteOwnerAccountId } from "../../db/user-data-account";
import { logger } from "../../main/logger";
import { addRelease, step, up } from "../../main/runtime/layer-helpers";
import {
  AppScopeTag,
  AuthServiceTag,
  ModelServiceTag,
  NoteRecordingServiceTag,
  NoteTranscriptStoreTag,
  RemoteConfigServiceTag,
  SettingsServiceTag,
  SettingsSyncServiceTag,
} from "../../main/runtime/tags";
import { isDesktopNotesEnabled } from "../../main/utils/feature-flags";
import { getAmicalClientInfo, getUserAgent } from "../../utils/http-client";
import { isMacOS, isWindows } from "../../utils/platform";
import {
  runAuthEffect,
  type AuthService,
  type AuthState,
} from "../auth-service";
import { recordingMode } from "../meeting-notes/recording-mode";
import {
  noteSpeechModel,
  type NoteSpeechModel,
} from "../meeting-notes/speech-model";
import NotesService from "../notes-service";
import { waitForNoteOnServer } from "../notes/note-on-server";
import { loadDictationContext } from "../transcription/load-dictation-context";
import { openAudioCapture, type OpenCapture } from "./capture-process";
import { notesEndpoint } from "./endpoint";
import {
  NOTE_UPLOAD_TIMINGS,
  NoteUpload,
  type NoteUploadAuth,
  type NoteUploadDeps,
  type NoteUploadStatus,
  type NoteUploadTimings,
} from "./note-upload";
import { NoteRecorder, type CaptureStatus } from "./recorder";
import { noteRecordingView, type NoteRecordingView } from "./recording-view";
import {
  noteRecordingsDir,
  RecordingFiles,
  type NoteSpec,
} from "./recording-files";
import type {
  NoteRecordingState,
  RecordingNotice,
  RecordingUpload,
} from "./recording-notices";
import { checkSystemAudio } from "./system-audio-permission";
import {
  isDiskFull,
  MAX_NOTE_RECORDING_MS,
  PCM_BYTES_PER_MS,
  tracksForMode,
  type SystemAudio,
} from "./types";
import { UploadGate } from "./upload-gate";

const DAY_MS = 24 * 60 * 60 * 1000;
// Without a connection, the rest of the audio can wait for hours.
const FINISHING_MAX_MS = 10_000;
// The audio of a local recording stays this long after capture; when its
// transcript is final, the transcription service gives it a nearer date.
const AUDIO_KEPT_WITHOUT_TRANSCRIPT_MS = 30 * DAY_MS;

/** Why a recording did not start. The page has a text for each. */
export type StartFailure =
  | {
      reason:
        | "not_available"
        | "already_recording"
        | "note_missing"
        /** Its recordings have the maximum of a note together. */
        | "note_full"
        | "disk_full"
        | "microphone_denied"
        | "speech_model_not_selected"
        | "local_models_unsupported"
        | "capture_failed";
    }
  | { reason: "speech_model_not_downloaded"; model: string };

export class NoteRecordingFailed extends Data.TaggedError(
  "NoteRecordingFailed",
)<{ readonly failure: StartFailure }> {
  override get message(): string {
    return `The recording did not start: ${this.failure.reason}`;
  }
}

export interface NoteRecordingServiceOptions {
  /** Recording on this device: unpackaged builds, or the flag. */
  isLocalEnabled: () => boolean;
  /** Upload to the server: local recording is on and an endpoint is set. */
  isCloudEnabled: () => boolean;
  speechModel: Effect.Effect<NoteSpeechModel>;
  auth: NoteUploadAuth;
  rootDir: string;
  client: NoteUploadDeps["client"];
  hints: Effect.Effect<Pick<NoteSpec, "languages" | "vocabulary">>;
  /** Asks for the permissions; fails without a microphone. */
  askPermissions: Effect.Effect<SystemAudio, NoteRecordingFailed>;
  openCapture: OpenCapture;
  timings: NoteUploadTimings;
  transcript: NoteUploadDeps["transcript"];
  noteOnServer: NoteUploadDeps["noteOnServer"];
}

/** The upload of a cloud recording. A local recording has none. */
interface Entry {
  files: RecordingFiles;
  upload: NoteUpload;
  fiber: Fiber.Fiber<void> | null;
  /** The server refused it; nothing more until the user changes. */
  denied: boolean;
  /** What the listeners know. */
  reported: RecordingUpload | null;
}

export interface NoteRecordingStatus {
  recordingId: string | null;
  capture: CaptureStatus | null;
  recordings: ({ recordingId: string } & NoteUploadStatus)[];
}

export interface NoteRecordingRef {
  recordingId: string;
  noteId: string;
}

export interface ShownNoteRecording extends NoteRecordingRef {
  /** False while the rest of its audio is being sent. */
  capturing: boolean;
}

interface NoteRecordingEvents {
  "recording-started": [NoteRecordingRef];
  "capture-ended": [NoteRecordingRef & { processing: RecordingProcessing }];
  /** The server has all audio of a cloud recording; also in later runs. */
  "audio-sent": [NoteRecordingRef];
  /** The note was deleted; the recording and its audio are deleted. */
  "recording-removed": [NoteRecordingRef];
  /** The audio of a local recording was kept long enough and is deleted. */
  "audio-deleted": [NoteRecordingRef];
  /** noteState() of the note changed, or a part without text was found. */
  "state-changed": [{ noteId: string }];
  /** What earlier runs left is open, and the index agrees with the folders. */
  loaded: [];
}

/** Each of these changes the recordings of a note, or the one that runs. */
export const NOTE_RECORDING_CHANGE_EVENTS = [
  "recording-started",
  "capture-ended",
  "audio-sent",
  "recording-removed",
  "audio-deleted",
  "state-changed",
] as const;

/**
 * Records meetings into notes. A cloud recording is uploaded only while the
 * user who made it is signed in, also in a later run of the app. A local
 * recording stays on the device.
 */
export class NoteRecordingService extends EventEmitter<NoteRecordingEvents> {
  /** Uploads of cloud recordings. */
  private readonly entries = new Map<string, Entry>();
  private readonly gate = new UploadGate();
  private readonly scope = Scope.makeUnsafe();
  private recorder: NoteRecorder | null = null;
  /** Ends when the capture end of the current recording is saved. */
  private captureEnd: Fiber.Fiber<void> | null = null;
  /** The recording that view() shows: the current one, or else the last one. */
  private viewed:
    | (NoteRecordingRef & { processing: RecordingProcessing })
    | null = null;
  /** When the capture of `viewed` ended. */
  private captureEndedAtMs = 0;
  private starting = false;
  /** System audio of the recording that runs. */
  private systemAudio: SystemAudio = "on";
  /** The last recording ended on its own, and the user did not close that. */
  private stopped: {
    noteId: string;
    notice: Extract<RecordingNotice, { kind: "stopped" }>;
  } | null = null;
  /**
   * Where the user closed the notices of the recording that runs. The pill has
   * no sign for them; the note still shows those that were closed as a card.
   */
  private readonly closed = new Map<RecordingNotice["kind"], "card" | "note">();
  private userId: string | null = null;
  private loaded = false;
  private audioSweep: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: NoteRecordingServiceOptions) {
    super();
  }

  static readonly Live: Layer.Layer<
    NoteRecordingServiceTag,
    never,
    | AuthServiceTag
    | SettingsServiceTag
    | ModelServiceTag
    | RemoteConfigServiceTag
    | NoteTranscriptStoreTag
    | SettingsSyncServiceTag
    | AppScopeTag
  > = Layer.effect(
    NoteRecordingServiceTag,
    Effect.gen(function* () {
      if (!isMacOS() && !isWindows()) return null;
      const authService = yield* AuthServiceTag;
      const settingsService = yield* SettingsServiceTag;
      const modelService = yield* ModelServiceTag;
      const remoteConfigService = yield* RemoteConfigServiceTag;
      const transcript = yield* NoteTranscriptStoreTag;
      const syncService = yield* SettingsSyncServiceTag;
      const appScope = yield* AppScopeTag;
      const context = yield* Effect.context<never>();

      const isLocalEnabled = () => isDesktopNotesEnabled(remoteConfigService);
      const service = new NoteRecordingService({
        isLocalEnabled,
        isCloudEnabled: () => isLocalEnabled() && notesEndpoint() !== "",
        speechModel: Effect.promise(() => noteSpeechModel(modelService)),
        auth: makeNoteAuth(authService),
        rootDir: noteRecordingsDir(),
        client: () => ({
          endpoint: notesEndpoint(),
          userAgent: getUserAgent(),
          clientInfo: getAmicalClientInfo(),
        }),
        hints: Effect.promise(async () => {
          const context = await loadDictationContext({ settingsService });
          const { languages, vocabulary } = context;
          return { languages, vocabulary };
        }),
        askPermissions,
        openCapture: openAudioCapture,
        timings: NOTE_UPLOAD_TIMINGS,
        transcript,
        noteOnServer: (noteId, userId, onBlocked) =>
          waitForNoteOnServer(noteId, userId, {
            wake: () => syncService.wake(),
            onBlocked,
          }),
      });

      const notesService = NotesService.getInstance();
      const onAuthenticated = (state: AuthState) =>
        service.setUser(state.userInfo?.sub ?? null);
      const onLoggedOut = () => service.setUser(null);
      const onNotesChanged = () => {
        Effect.runForkWith(context)(service.deleteRemovedRecordings());
      };
      authService.on("authenticated", onAuthenticated);
      authService.on("logged-out", onLoggedOut);
      notesService.on("note-deleted", onNotesChanged);
      syncService.on("items-changed", onNotesChanged);
      const stopConfig = remoteConfigService.onChange(() => service.refresh());
      yield* Scope.addFinalizer(
        appScope,
        Effect.sync(() => {
          authService.off("authenticated", onAuthenticated);
          authService.off("logged-out", onLoggedOut);
          notesService.off("note-deleted", onNotesChanged);
          syncService.off("items-changed", onNotesChanged);
          stopConfig();
        }),
      );
      yield* addRelease(
        appScope,
        "Shutting down note recording service...",
        "noteRecordingService",
        () => Effect.runPromiseWith(context)(service.shutdown()),
      );
      const state = yield* step(() =>
        runAuthEffect(authService.getAuthState()).catch(() => null),
      );
      if (state?.isAuthenticated) onAuthenticated(state);
      else service.refresh();
      logger.main.info("Note recording service initialized");
      up("noteRecordingService");
      return service;
    }),
  );

  /** The signed-in user changed; null = nobody is signed in. */
  setUser(userId: string | null): void {
    if (userId !== this.userId) {
      for (const entry of this.entries.values()) entry.denied = false;
    }
    this.userId = userId;
    this.refresh();
  }

  /** Starts and stops uploads for the user and the feature flag of now. */
  refresh(): void {
    if (this.options.isLocalEnabled() && !this.loaded) {
      this.loaded = true;
      this.load();
    }
    for (const entry of this.entries.values()) this.updateUpload(entry);
  }

  isLocalEnabled(): boolean {
    return this.options.isLocalEnabled();
  }

  /** load() is done: the "loaded" event was sent. */
  get isLoaded(): boolean {
    return this.loaded;
  }

  /** Records into a note that the user sees, in every sign-in state. */
  start(noteId: string): Effect.Effect<void, NoteRecordingFailed> {
    return Effect.gen({ self: this }, function* () {
      if (!this.options.isLocalEnabled()) {
        return yield* startFailed({ reason: "not_available" });
      }
      if (this.starting || this.recorder) {
        return yield* startFailed({ reason: "already_recording" });
      }
      this.starting = true;
      yield* this.startRecorder(noteId).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.starting = false;
          }),
        ),
      );
    });
  }

  /** Ends capture. Resolves when the capture end is saved. */
  stop(): Effect.Effect<void> {
    return Effect.suspend(() => {
      const { recorder, captureEnd } = this;
      if (!recorder) return Effect.void;
      return recorder
        .stop()
        .pipe(
          Effect.andThen(captureEnd ? Fiber.await(captureEnd) : Effect.void),
          Effect.asVoid,
        );
    });
  }

  pause(): void {
    this.recorder?.pause();
  }

  resume(): void {
    this.recorder?.resume();
  }

  /** The recording whose capture runs now. */
  current(): NoteRecordingRef | null {
    const { viewed, recorder } = this;
    if (!viewed || recorder?.recordingId !== viewed.recordingId) return null;
    return { recordingId: viewed.recordingId, noteId: viewed.noteId };
  }

  /** The recording that view() shows, also after its capture. */
  shown(): ShownNoteRecording | null {
    const view = this.view();
    if (!view) return null;
    const { recordingId, noteId, phase } = view;
    return { recordingId, noteId, capturing: phase !== "finishing" };
  }

  /** The recording that runs, and for a moment the one that is being sent. */
  view(): NoteRecordingView | null {
    const { viewed, recorder } = this;
    if (!viewed) return null;
    const { recordingId } = viewed;
    const active = recorder?.recordingId === recordingId ? recorder : null;
    if (!active && Date.now() - this.captureEndedAtMs > FINISHING_MAX_MS)
      return null;
    return noteRecordingView(
      viewed,
      active?.status() ?? null,
      this.entries.get(recordingId)?.upload.status() ?? null,
      active ? this.noticesOf(active) : [],
      (kind) => this.closed.has(kind),
    );
  }

  /** What the page of a note shows of its recordings, next to their rows. */
  noteState(noteId: string): NoteRecordingState {
    const { recorder, stopped } = this;
    const notices: RecordingNotice[] = [];
    if (recorder && this.current()?.noteId === noteId) {
      notices.push(
        ...this.noticesOf(recorder).filter(
          ({ kind }) => this.closed.get(kind) !== "note",
        ),
      );
    } else if (stopped?.noteId === noteId) {
      notices.push(stopped.notice);
    }
    const uploads = [...this.entries.values()]
      .filter(({ files }) => files.spec.noteId === noteId)
      .map((entry) => [entry.files.recordingId, this.uploadOf(entry)]);
    return { notices, uploads: Object.fromEntries(uploads) };
  }

  /** Also those that the user closed. */
  private noticesOf(recorder: NoteRecorder): RecordingNotice[] {
    const { systemAudio } = this;
    return [
      ...(systemAudio === "on"
        ? []
        : [
            {
              kind: "no_system_audio",
              supported: systemAudio === "denied",
            } as const,
          ]),
      ...recorder.notices(),
    ];
  }

  /** The user closed a notice in the note, until its problem ends. */
  closeNotice(noteId: string, kind: RecordingNotice["kind"]): void {
    if (kind === "stopped") this.stopped = null;
    else this.closed.set(kind, "note");
    this.emit("state-changed", { noteId });
  }

  /** The user closed its card. */
  closeCard(kind: RecordingNotice["kind"]): void {
    this.closed.set(kind, "card");
  }

  status(): NoteRecordingStatus {
    return {
      recordingId: this.recorder?.recordingId ?? null,
      capture: this.recorder?.status() ?? null,
      recordings: [...this.entries].map(([recordingId, { upload }]) => ({
        recordingId,
        ...upload.status(),
      })),
    };
  }

  /**
   * Deletes the recordings whose note was deleted, here or on another device:
   * the capture stops, the upload ends, and the audio goes. The row goes last,
   * so what does not work now is tried again later.
   */
  deleteRemovedRecordings(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      for (const { id, noteId } of listRemovedNoteRecordings()) {
        if (id === this.recorder?.recordingId) yield* this.stop();
        const entry = this.entries.get(id);
        if (entry) {
          this.entries.delete(id);
          if (entry.fiber) yield* Fiber.interrupt(entry.fiber);
          entry.files.close();
        }
        this.removeRecording(id, noteId);
      }
    });
  }

  private removeRecording(id: string, noteId: string): void {
    try {
      RecordingFiles.remove(this.options.rootDir, id);
    } catch (error) {
      logger.noteRecording.error("Cannot delete a recording", {
        recordingId: id,
        error,
      });
      return;
    }
    deleteNoteRecording(id);
    this.emit("recording-removed", { recordingId: id, noteId });
  }

  /** Ends capture and uploads; the next run continues the uploads. */
  shutdown(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      yield* this.stop();
      if (this.audioSweep) clearInterval(this.audioSweep);
      yield* Scope.close(this.scope, Exit.void);
      for (const { files } of this.entries.values()) files.close();
      this.entries.clear();
    });
  }

  private startRecorder(
    noteId: string,
  ): Effect.Effect<void, NoteRecordingFailed> {
    return Effect.gen({ self: this }, function* () {
      const context = yield* Effect.context<never>();
      const notesService = NotesService.getInstance();
      if (!(yield* Effect.promise(() => notesService.getNote(noteId)))) {
        return yield* startFailed({ reason: "note_missing" });
      }
      const maxMs = recordingMsLeft(noteId);
      if (maxMs <= 0) return yield* startFailed({ reason: "note_full" });
      const mode = recordingMode(yield* this.uploadUser());
      const { processing } = mode;
      const systemAudio = yield* this.options.askPermissions;
      const captureMode = systemAudio === "on" ? "dual" : "mic";
      const hints = yield* this.options.hints;
      const recorder = new NoteRecorder({
        mode: captureMode,
        maxMs,
        openCapture: this.options.openCapture,
        createFiles: (startedAtUnixMs) => {
          const files = RecordingFiles.create(this.options.rootDir, mode, {
            recordingId: createEntityId("recording"),
            noteId,
            startedAtUnixMs,
            tracks: tracksForMode(captureMode),
            ...hints,
          });
          // Only now, so that a start that fails leaves no empty note.
          notesService.saveDraft(noteId);
          // The note was deleted while capture started.
          if (!this.insertRow(files, "capturing")) {
            void files.delete();
            throw new NoteRecordingFailed({
              failure: { reason: "note_missing" },
            });
          }
          return files;
        },
        onNotices: () => {
          // A problem that ended and comes back is a new one.
          const kinds = this.noticesOf(recorder).map(({ kind }) => kind);
          for (const kind of this.closed.keys())
            if (!kinds.includes(kind)) this.closed.delete(kind);
          this.emit("state-changed", { noteId });
        },
      });
      this.systemAudio = systemAudio;
      this.stopped = null;
      this.closed.clear();
      this.recorder = recorder;
      const files = yield* recorder.start().pipe(
        Effect.tapCause(() =>
          Effect.sync(() => {
            this.recorder = null;
          }),
        ),
        Effect.catchTag("CaptureFailed", ({ message, cause }) => {
          logger.noteRecording.error("Note recording did not start", {
            message,
          });
          if (cause instanceof NoteRecordingFailed) return Effect.fail(cause);
          return startFailed({
            reason: isDiskFull(cause) ? "disk_full" : "capture_failed",
          });
        }),
      );
      const recording = { recordingId: files.recordingId, noteId };
      this.viewed = { ...recording, processing };
      if (processing === "cloud") {
        const entry = this.addEntry(files);
        this.gate.setRecording(() => entry.upload.liveWaitMs());
        this.updateUpload(entry);
      }
      this.emit("recording-started", recording);
      // Capture can also end on its own: the note is full, a full disk.
      this.captureEnd = Effect.runForkWith(context)(
        recorder.awaitEnd().pipe(
          Effect.andThen(
            Effect.sync(() => {
              this.recorder = null;
              this.captureEnd = null;
              this.captureEndedAtMs = Date.now();
              this.gate.setRecording(null);
              const { stopReason: reason } = recorder;
              if (reason) {
                this.stopped = { noteId, notice: { kind: "stopped", reason } };
              }
              setNoteRecordingCaptureEnded(
                recording.recordingId,
                captureEnded(files),
              );
              // No upload keeps the files of a local recording open.
              if (processing !== "cloud") files.close();
              this.emit("capture-ended", { ...recording, processing });
            }),
          ),
        ),
      );
    });
  }

  /**
   * The user that a new recording is uploaded for; null = the recording is for
   * the device. The selected speech model decides, and no other one is used.
   */
  private uploadUser(): Effect.Effect<string | null, NoteRecordingFailed> {
    return Effect.gen({ self: this }, function* () {
      const model = yield* this.options.speechModel;
      switch (model.status) {
        case "local":
          return null;
        case "cloud":
          if (!this.options.isCloudEnabled())
            return yield* startFailed({ reason: "not_available" });
          // A sign-out clears this selection a moment later.
          return (
            this.userId ??
            (yield* startFailed({ reason: "speech_model_not_selected" }))
          );
        case "not_downloaded":
          return yield* startFailed({
            reason: "speech_model_not_downloaded",
            model: model.name,
          });
        case "not_selected":
          return yield* startFailed({ reason: "speech_model_not_selected" });
        case "local_models_unsupported":
          return yield* startFailed({ reason: "local_models_unsupported" });
      }
    });
  }

  /** Opens what earlier runs left, and makes the index agree with the folders. */
  private load(): void {
    const { rootDir } = this.options;
    const sweep = () => {
      this.sweepAudio();
      Effect.runFork(this.deleteRemovedRecordings());
    };
    sweep();
    this.audioSweep = setInterval(sweep, DAY_MS);
    const owner = noteOwnerAccountId();
    const rows = new Map(allNoteRecordings().map((row) => [row.id, row]));
    for (const files of RecordingFiles.loadAll(rootDir)) {
      const row = rows.get(files.recordingId);
      // Its folder could not be deleted; the next sweep tries again.
      if (row?.audioState === "removed") {
        files.close();
        continue;
      }
      // The app ended during capture, maybe after the upload; loadAll has
      // ended the capture.
      if (row && row.durationMs === null) {
        setNoteRecordingCaptureEnded(row.id, captureEnded(files));
      }
      // Without a note, a folder stays only for another owner or for the
      // upload rule.
      const noNote = !row && !this.insertRow(files, "on_device");
      const ownFolder =
        files.ownerAccountId === null || files.ownerAccountId === owner;
      if (noNote && files.processing === "local" && ownFolder) {
        void files.delete();
        continue;
      }
      if (files.processing === "cloud") this.addEntry(files);
      else files.close();
    }
    for (const row of rows.values()) {
      // A sent recording is on the server also without its files.
      const onDevice =
        row.audioState === "capturing" || row.audioState === "on_device";
      if (onDevice && !RecordingFiles.exists(rootDir, row.id)) {
        setNoteRecordingAudioDeleted(row.id);
      }
    }
    this.emit("loaded");
  }

  /** Deletes the audio that was kept long enough; for every owner. */
  private sweepAudio(): void {
    for (const { id, noteId } of listNoteRecordingsWithDueAudio(Date.now())) {
      RecordingFiles.remove(this.options.rootDir, id);
      setNoteRecordingAudioDeleted(id);
      this.emit("audio-deleted", { recordingId: id, noteId });
    }
  }

  /** The index row of these files; false, and no row, when the note is gone. */
  private insertRow(
    files: RecordingFiles,
    audioState: RecordingAudioState,
  ): boolean {
    const { spec } = files;
    return insertNoteRecording({
      id: files.recordingId,
      noteId: spec.noteId,
      accountId: files.ownerAccountId,
      processing: files.processing,
      startedAtMs: spec.startedAtUnixMs,
      tracks: spec.tracks,
      audioState,
      ...(audioState === "on_device"
        ? captureEnded(files)
        : { durationMs: durationMs(files), pauses: files.pauses }),
    });
  }

  private addEntry(files: RecordingFiles): Entry {
    const { auth, client, timings, transcript, noteOnServer } = this.options;
    const entry: Entry = {
      files,
      upload: new NoteUpload(files, {
        auth,
        client,
        timings,
        transcript,
        noteOnServer,
        onAudioSent: (recordingId) => {
          if (markNoteRecordingSent(recordingId))
            this.emit("audio-sent", { recordingId, noteId: files.spec.noteId });
        },
        onMaxMs: (maxMs) => {
          if (files.recordingId === this.recorder?.recordingId)
            this.recorder.setServerMaxMs(maxMs);
        },
        onTextGap: (gap) => {
          if (saveNoteRecordingTextGap(files.recordingId, gap))
            this.emit("state-changed", { noteId: files.spec.noteId });
        },
        onProgress: () => this.reportUpload(entry),
        gate: this.gate,
      }),
      fiber: null,
      denied: false,
      reported: null,
    };
    this.entries.set(files.recordingId, entry);
    return entry;
  }

  private uploadOf({ files, upload, denied }: Entry): RecordingUpload {
    if (files.userId !== this.userId) return "sign_in";
    return denied ? "refused" : upload.progress();
  }

  private reportUpload(entry: Entry): void {
    const upload = this.uploadOf(entry);
    if (upload === entry.reported) return;
    entry.reported = upload;
    this.emit("state-changed", { noteId: entry.files.spec.noteId });
  }

  private updateUpload(entry: Entry): void {
    const { processing, userId } = entry.files;
    const shouldRun =
      this.options.isCloudEnabled() &&
      processing === "cloud" &&
      userId !== null &&
      userId === this.userId &&
      !entry.denied;
    if (shouldRun && !entry.fiber) {
      entry.fiber = Effect.runSync(
        Effect.forkIn(this.runUpload(entry), this.scope),
      );
    } else if (!shouldRun && entry.fiber) {
      const { fiber } = entry;
      entry.fiber = null;
      Effect.runFork(Fiber.interrupt(fiber));
    }
    this.reportUpload(entry);
  }

  private runUpload(entry: Entry): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const result = yield* entry.upload.run();
      switch (result) {
        case "denied":
          entry.denied = true;
          entry.fiber = null;
          this.reportUpload(entry);
          return;
        // The server's two reasons to delete audio.
        case "secured":
        case "deleted": {
          const { recordingId, spec } = entry.files;
          if (recordingId === this.recorder?.recordingId) yield* this.stop();
          this.entries.delete(recordingId);
          // First the state: after a crash, a secured folder is uploaded again
          // and gets the same answer, and a removed one is deleted.
          setNoteRecordingAudioState(
            recordingId,
            result === "secured" ? "uploaded" : "removed",
          );
          yield* Effect.promise(() => entry.files.delete());
          if (result === "deleted") {
            deleteNoteRecording(recordingId);
            this.emit("recording-removed", {
              recordingId,
              noteId: spec.noteId,
            });
          }
        }
      }
    });
  }
}

const startFailed = (failure: StartFailure) =>
  Effect.fail(new NoteRecordingFailed({ failure }));

/** What the recordings of a note leave of its maximum. */
const recordingMsLeft = (noteId: string): number =>
  listNoteRecordings(noteId).reduce(
    (left, { durationMs }) => left - (durationMs ?? 0),
    MAX_NOTE_RECORDING_MS,
  );

/** The index fields of a recording whose capture ends now. */
const captureEnded = (files: RecordingFiles) => ({
  durationMs: durationMs(files),
  // The audio of a local recording is deleted after this date.
  audioDeleteAfterMs:
    files.processing === "local"
      ? Date.now() + AUDIO_KEPT_WITHOUT_TRANSCRIPT_MS
      : null,
  pauses: files.pauses,
});

const durationMs = ({ captureEndBytes }: RecordingFiles): number | null =>
  captureEndBytes === null ? null : captureEndBytes / PCM_BYTES_PER_MS;

export function makeNoteAuth(authService: AuthService): NoteUploadAuth {
  return {
    token: (userId) =>
      authService.refreshTokenIfNeeded().pipe(
        Effect.andThen(authService.getAuthState()),
        Effect.map((state) =>
          state?.isAuthenticated && state.userInfo?.sub === userId
            ? state.idToken
            : null,
        ),
        Effect.catchTag("AuthServiceFailure", () => Effect.succeed(null)),
      ),
    refresh: () => authService.refreshTokenIfNeeded(true),
  };
}

const askPermissions: Effect.Effect<SystemAudio, NoteRecordingFailed> =
  Effect.gen(function* () {
    if (isWindows()) {
      // Windows does not ask, and has no permission for the system audio.
      const status = systemPreferences.getMediaAccessStatus("microphone");
      return status === "denied" || status === "restricted"
        ? yield* startFailed({ reason: "microphone_denied" })
        : "on";
    }
    const microphone = yield* Effect.promise(() =>
      systemPreferences.askForMediaAccess("microphone"),
    );
    if (!microphone) return yield* startFailed({ reason: "microphone_denied" });
    return yield* Effect.promise(() => checkSystemAudio());
  });
