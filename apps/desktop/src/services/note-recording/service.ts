import { EventEmitter } from "node:events";
import { app, systemPreferences } from "electron";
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
  NoteRecordingServiceTag,
  NoteTranscriptStoreTag,
  RemoteConfigServiceTag,
  SettingsServiceTag,
  SettingsSyncServiceTag,
} from "../../main/runtime/tags";
import { DESKTOP_NOTE_RECORDING_FLAG } from "../../types/remote-config";
import { getAmicalClientInfo, getUserAgent } from "../../utils/http-client";
import { isAmicalCloudSelectionValue } from "../../utils/model-selection";
import { isMacOS } from "../../utils/platform";
import {
  runAuthEffect,
  type AuthService,
  type AuthState,
} from "../auth-service";
import { resolveRecordingMode } from "../meeting-notes/recording-mode";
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
import { checkSystemAudioPermission } from "./system-audio-permission";
import {
  errorMessage,
  MAX_NOTE_RECORDING_MS,
  PCM_BYTES_PER_MS,
  tracksForMode,
  type CaptureMode,
} from "./types";
import { UploadGate } from "./upload-gate";

const NOTE_MISSING = "The note does not exist.";
const NOTE_FULL =
  "This note already has 4 hours of recordings. Record into a new note.";

const DAY_MS = 24 * 60 * 60 * 1000;
// The audio of a local recording stays this long after capture; when its
// transcript is final, the transcription service gives it a nearer date.
const AUDIO_KEPT_WITHOUT_TRANSCRIPT_MS = 30 * DAY_MS;

/** A recording could not start; the message is for the user. */
export class NoteRecordingFailed extends Data.TaggedError(
  "NoteRecordingFailed",
)<{
  readonly message: string;
}> {}

export interface NoteRecordingServiceOptions {
  /** Recording on this device: unpackaged builds, or the flag. */
  isLocalEnabled: () => boolean;
  /** Upload to the server: local recording is on and an endpoint is set. */
  isCloudEnabled: () => boolean;
  /** The selected speech model is the Amical Cloud model. */
  cloudSpeechSelected: Effect.Effect<boolean>;
  auth: NoteUploadAuth;
  rootDir: string;
  client: NoteUploadDeps["client"];
  hints: Effect.Effect<Pick<NoteSpec, "languages" | "vocabulary">>;
  /** Asks for the permissions; fails without a microphone. */
  chooseMode: Effect.Effect<CaptureMode, NoteRecordingFailed>;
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

interface NoteRecordingEvents {
  "recording-started": [NoteRecordingRef];
  "capture-ended": [NoteRecordingRef & { processing: RecordingProcessing }];
  /** The server has all audio of a cloud recording; also in later runs. */
  "audio-sent": [NoteRecordingRef];
  /** The note was deleted; the recording and its audio are deleted. */
  "recording-removed": [NoteRecordingRef];
  /** The audio of a local recording was kept long enough and is deleted. */
  "audio-deleted": [NoteRecordingRef];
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
  private readonly scope = Effect.runSync(Scope.make());
  private recorder: NoteRecorder | null = null;
  /** Ends when the capture end of the current recording is saved. */
  private captureEnd: Fiber.Fiber<void> | null = null;
  /** The recording that view() shows: the current one, or else the last one. */
  private viewed:
    | (NoteRecordingRef & { processing: RecordingProcessing })
    | null = null;
  private starting = false;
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
    | RemoteConfigServiceTag
    | NoteTranscriptStoreTag
    | SettingsSyncServiceTag
    | AppScopeTag
  > = Layer.effect(
    NoteRecordingServiceTag,
    Effect.gen(function* () {
      if (!isMacOS()) return null;
      const authService = yield* AuthServiceTag;
      const settingsService = yield* SettingsServiceTag;
      const remoteConfigService = yield* RemoteConfigServiceTag;
      const transcript = yield* NoteTranscriptStoreTag;
      const syncService = yield* SettingsSyncServiceTag;
      const appScope = yield* AppScopeTag;

      const isLocalEnabled = () =>
        !app.isPackaged ||
        remoteConfigService.getConfig().flags[DESKTOP_NOTE_RECORDING_FLAG] ===
          true;
      const service = new NoteRecordingService({
        isLocalEnabled,
        isCloudEnabled: () => isLocalEnabled() && notesEndpoint() !== "",
        cloudSpeechSelected: Effect.promise(async () =>
          isAmicalCloudSelectionValue(
            await settingsService.getDefaultSpeechModel(),
          ),
        ),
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
        chooseMode,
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
        Effect.runFork(service.deleteRemovedRecordings());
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
        () => Effect.runPromise(service.shutdown()),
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
        return yield* startFailed("Note recording is not available.");
      }
      if (this.starting || this.recorder) {
        return yield* startFailed("A recording is already running.");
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

  view(): NoteRecordingView | null {
    const { viewed, recorder } = this;
    if (!viewed) return null;
    const { recordingId } = viewed;
    return noteRecordingView(
      viewed,
      recorder?.recordingId === recordingId ? recorder.status() : null,
      this.entries.get(recordingId)?.upload.status() ?? null,
    );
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
        try {
          RecordingFiles.remove(this.options.rootDir, id);
        } catch (error) {
          logger.noteRecording.error("Cannot delete a recording", {
            recordingId: id,
            error,
          });
          continue;
        }
        deleteNoteRecording(id);
        this.emit("recording-removed", { recordingId: id, noteId });
      }
    });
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
      const notesService = NotesService.getInstance();
      if (!(yield* Effect.promise(() => notesService.getNote(noteId)))) {
        return yield* startFailed(NOTE_MISSING);
      }
      const maxMs = recordingMsLeft(noteId);
      if (maxMs <= 0) return yield* startFailed(NOTE_FULL);
      const captureMode = yield* this.options.chooseMode;
      const hints = yield* this.options.hints;
      const mode = resolveRecordingMode({
        signedInUserId: this.userId,
        cloudSpeechSelected: yield* this.options.cloudSpeechSelected,
        cloudEnabled: this.options.isCloudEnabled(),
      });
      const { processing } = mode;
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
            throw new Error(NOTE_MISSING);
          }
          return files;
        },
      });
      this.recorder = recorder;
      const files = yield* recorder.start().pipe(
        Effect.tapCause(() =>
          Effect.sync(() => {
            this.recorder = null;
          }),
        ),
        Effect.catchTag("CaptureFailed", ({ message }) => startFailed(message)),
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
      this.captureEnd = Effect.runFork(
        recorder.awaitEnd().pipe(
          Effect.andThen(
            Effect.sync(() => {
              this.recorder = null;
              this.captureEnd = null;
              this.gate.setRecording(null);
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
        gate: this.gate,
      }),
      fiber: null,
      denied: false,
    };
    this.entries.set(files.recordingId, entry);
    return entry;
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
  }

  private runUpload(entry: Entry): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const result = yield* entry.upload.run();
      switch (result) {
        case "denied":
          entry.denied = true;
          entry.fiber = null;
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

const startFailed = (message: string) =>
  Effect.fail(new NoteRecordingFailed({ message }));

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

/** Without system audio, only the microphone. */
const chooseMode: Effect.Effect<CaptureMode, NoteRecordingFailed> = Effect.gen(
  function* () {
    const microphone = yield* Effect.promise(() =>
      systemPreferences.askForMediaAccess("microphone"),
    );
    if (!microphone) {
      return yield* startFailed("Microphone access is not granted.");
    }
    const systemAudio = yield* Effect.tryPromise({
      try: () => checkSystemAudioPermission(),
      catch: (cause) =>
        new NoteRecordingFailed({ message: errorMessage(cause) }),
    });
    return systemAudio ? "dual" : "mic";
  },
);
