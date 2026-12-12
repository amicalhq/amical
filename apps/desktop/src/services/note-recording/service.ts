import path from "node:path";
import { app, systemPreferences } from "electron";
import { Data, Effect, Exit, Fiber, Layer, Scope } from "effect";
import { createEntityId } from "@amical/types";
import { logger } from "../../main/logger";
import { addRelease, step, up } from "../../main/runtime/layer-helpers";
import {
  AppScopeTag,
  AuthServiceTag,
  NoteRecordingServiceTag,
  RemoteConfigServiceTag,
  SettingsServiceTag,
} from "../../main/runtime/tags";
import { DESKTOP_NOTE_RECORDING_FLAG } from "../../types/remote-config";
import { getAmicalClientInfo, getUserAgent } from "../../utils/http-client";
import { isMacOS } from "../../utils/platform";
import {
  runAuthEffect,
  type AuthService,
  type AuthState,
} from "../auth-service";
import { loadDictationContext } from "../transcription/load-dictation-context";
import { openAudioCapture, type OpenCapture } from "./capture-process";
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
import { RecordingFiles, type NoteSpec } from "./recording-files";
import { checkSystemAudioPermission } from "./system-audio-permission";
import { errorMessage, tracksForMode, type CaptureMode } from "./types";
import { UploadGate } from "./upload-gate";

const RECORDINGS_DIR = "note-recordings";
const DEV_ENDPOINT = "http://localhost:5003";

const endpointFromEnvironment = (): string =>
  process.env.NOTES_API_ENDPOINT ||
  __BUNDLED_NOTES_API_ENDPOINT ||
  (app.isPackaged ? "" : DEV_ENDPOINT);

/** A recording could not start; the message is for the user. */
export class NoteRecordingFailed extends Data.TaggedError(
  "NoteRecordingFailed",
)<{
  readonly message: string;
}> {}

export interface NoteRecordingServiceOptions {
  isEnabled: () => boolean;
  auth: NoteUploadAuth;
  rootDir: string;
  client: NoteUploadDeps["client"];
  hints: Effect.Effect<Pick<NoteSpec, "languages" | "vocabulary">>;
  /** Asks for the permissions; fails without a microphone. */
  chooseMode: Effect.Effect<CaptureMode, NoteRecordingFailed>;
  openCapture: OpenCapture;
  timings: NoteUploadTimings;
}

interface Entry {
  files: RecordingFiles;
  upload: NoteUpload;
  fiber: Fiber.Fiber<void> | null;
  /** The server refused this user; nothing more until the user changes. */
  denied: boolean;
}

export interface NoteRecordingStatus {
  recordingId: string | null;
  capture: CaptureStatus | null;
  recordings: ({ recordingId: string } & NoteUploadStatus)[];
}

/**
 * Records notes and brings them to the server. A recording is uploaded only
 * while the user who made it is signed in, also in a later run of the app.
 */
export class NoteRecordingService {
  private readonly entries = new Map<string, Entry>();
  private readonly gate = new UploadGate();
  private readonly scope = Effect.runSync(Scope.make());
  private readonly listeners = new Set<(recording: boolean) => void>();
  private recorder: NoteRecorder | null = null;
  /** The recording that view() shows: the current one, or else the last one. */
  private viewId: string | null = null;
  private starting = false;
  private userId: string | null = null;
  private loaded = false;

  constructor(private readonly options: NoteRecordingServiceOptions) {}

  static readonly Live: Layer.Layer<
    NoteRecordingServiceTag,
    never,
    AuthServiceTag | SettingsServiceTag | RemoteConfigServiceTag | AppScopeTag
  > = Layer.effect(
    NoteRecordingServiceTag,
    Effect.gen(function* () {
      if (!isMacOS()) return null;
      const authService = yield* AuthServiceTag;
      const settingsService = yield* SettingsServiceTag;
      const remoteConfigService = yield* RemoteConfigServiceTag;
      const appScope = yield* AppScopeTag;

      const service = new NoteRecordingService({
        isEnabled: () =>
          (!app.isPackaged ||
            remoteConfigService.getConfig().flags[
              DESKTOP_NOTE_RECORDING_FLAG
            ] === true) &&
          endpointFromEnvironment() !== "",
        auth: makeUploadAuth(authService),
        rootDir: path.join(app.getPath("userData"), RECORDINGS_DIR),
        client: () => ({
          endpoint: endpointFromEnvironment(),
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
      });

      const onAuthenticated = (state: AuthState) =>
        service.setUser(state.userInfo?.sub ?? null);
      const onLoggedOut = () => service.setUser(null);
      authService.on("authenticated", onAuthenticated);
      authService.on("logged-out", onLoggedOut);
      const stopConfig = remoteConfigService.onChange(() => service.refresh());
      yield* Scope.addFinalizer(
        appScope,
        Effect.sync(() => {
          authService.off("authenticated", onAuthenticated);
          authService.off("logged-out", onLoggedOut);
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
    if (this.options.isEnabled() && !this.loaded) {
      this.loaded = true;
      for (const files of RecordingFiles.loadAll(this.options.rootDir)) {
        this.addEntry(files);
      }
    }
    for (const entry of this.entries.values()) this.updateUpload(entry);
  }

  start(): Effect.Effect<void, NoteRecordingFailed> {
    return Effect.gen({ self: this }, function* () {
      if (!this.options.isEnabled()) {
        return yield* startFailed("Note recording is not available.");
      }
      const { userId } = this;
      if (!userId) return yield* startFailed("Sign in to record a note.");
      if (this.starting || this.recorder) {
        return yield* startFailed("A recording is already running.");
      }
      this.starting = true;
      yield* this.startRecorder(userId).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.starting = false;
          }),
        ),
      );
    });
  }

  stop(): Effect.Effect<void> {
    return Effect.suspend(() => this.recorder?.stop() ?? Effect.void);
  }

  pause(): void {
    this.recorder?.pause();
  }

  resume(): void {
    this.recorder?.resume();
  }

  /** Tells when a recording has started (true) and when its capture ended. */
  onRecordingChange(listener: (recording: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  view(): NoteRecordingView | null {
    const { viewId, recorder } = this;
    if (!viewId) return null;
    return noteRecordingView(
      recorder?.recordingId === viewId ? recorder.status() : null,
      this.entries.get(viewId)?.upload.status() ?? null,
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

  /** Ends capture and uploads; the next run continues the uploads. */
  shutdown(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      yield* this.stop();
      yield* Scope.close(this.scope, Exit.void);
      for (const { files } of this.entries.values()) files.close();
      this.entries.clear();
    });
  }

  private startRecorder(
    userId: string,
  ): Effect.Effect<void, NoteRecordingFailed> {
    return Effect.gen({ self: this }, function* () {
      const mode = yield* this.options.chooseMode;
      const hints = yield* this.options.hints;
      const recorder = new NoteRecorder({
        mode,
        openCapture: this.options.openCapture,
        createFiles: (startedAtUnixMs) =>
          RecordingFiles.create(this.options.rootDir, userId, {
            recordingId: createEntityId("recording"),
            // Not a note of the notes list yet.
            noteId: createEntityId("note"),
            startedAtUnixMs,
            tracks: tracksForMode(mode),
            ...hints,
          }),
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
      const entry = this.addEntry(files);
      this.gate.setRecording(() => entry.upload.liveWaitMs());
      this.updateUpload(entry);
      this.viewId = files.recordingId;
      this.notify(true);
      // Capture can also end on its own: 12 h, a full disk.
      Effect.runFork(
        recorder.awaitEnd().pipe(
          Effect.andThen(
            Effect.sync(() => {
              this.recorder = null;
              this.gate.setRecording(null);
              this.notify(false);
            }),
          ),
        ),
      );
    });
  }

  private notify(recording: boolean): void {
    for (const listener of this.listeners) listener(recording);
  }

  private addEntry(files: RecordingFiles): Entry {
    const { auth, client, timings } = this.options;
    const entry: Entry = {
      files,
      upload: new NoteUpload(files, { auth, client, timings, gate: this.gate }),
      fiber: null,
      denied: false,
    };
    this.entries.set(files.recordingId, entry);
    return entry;
  }

  private updateUpload(entry: Entry): void {
    const shouldRun =
      this.options.isEnabled() &&
      entry.files.userId === this.userId &&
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
        // The only two reasons to delete audio.
        case "secured":
        case "deleted": {
          const { recordingId } = entry.files;
          if (recordingId === this.recorder?.recordingId) yield* this.stop();
          this.entries.delete(recordingId);
          yield* Effect.promise(() => entry.files.delete());
        }
      }
    });
  }
}

const startFailed = (message: string) =>
  Effect.fail(new NoteRecordingFailed({ message }));

function makeUploadAuth(authService: AuthService): NoteUploadAuth {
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
