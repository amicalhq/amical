import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { parseNoteViewSyncId } from "@amical/api-contracts/apps/v1";
import { Effect, Layer, Scope } from "effect";
import {
  getNoteGeneration,
  insertNoteGeneration,
  isEditedText,
  isOpenGeneration,
  listMeetingNoteIds,
  listNoteGenerations,
  markRunHandled,
  runOfText,
  updateOpenGeneration,
  type GenerationProducer,
} from "../../db/note-generations";
import {
  applyGenerationResult,
  deleteNoteView,
  getNoteView,
  serverViewState,
  summaryViewId,
  userChangeOf,
} from "../../db/note-views";
import { getNoteById } from "../../db/notes";
import { isReadOnlyDoc } from "../../db/settings-sync/note-docs";
import type {
  Model,
  NoteGeneration,
  NoteGenerationInputs,
} from "../../db/schema";
import { activeUserIdentity } from "../../db/settings-sync/active-state";
import { noteOwnerAccountId } from "../../db/user-data-account";
import type { SyncItemRef } from "../../db/settings-sync/types";
import { logger } from "../../main/logger";
import { up } from "../../main/runtime/layer-helpers";
import {
  AppScopeTag,
  AuthServiceTag,
  ModelServiceTag,
  NoteGenerationServiceTag,
  NoteRecordingServiceTag,
  NoteTranscriptStoreTag,
  SettingsServiceTag,
  SettingsSyncServiceTag,
  TranscriptionServiceTag,
} from "../../main/runtime/tags";
import { notesEndpoint } from "../note-recording/endpoint";
import { makeNoteAuth, type NoteRecordingRef } from "../note-recording/service";
import NotesService from "../notes-service";
import { CloudResultProducer } from "./cloud-producer";
import type { NoteLanguageModel } from "./language-model-client";
import { LocalResultProducer } from "./local-producer";
import { NotesApi } from "./notes-api";
import type {
  NoteResultProducer,
  ProducerChoice,
  ReportGeneration,
} from "./result-producer";
import { AUTO_LANGUAGE } from "./summary-prompt";
import type {
  NoteRecordingTranscript,
  NoteTranscriptChanged,
  NoteTranscriptStore,
} from "./transcript-store";

/** What the Summary tab shows of a note. */
export interface NoteSummaryState {
  view: {
    id: string;
    language: string;
    /** The text is not the result of a run any more. */
    edited: boolean;
    readOnly: boolean;
    revision: number;
  } | null;
  /** The run of the view that is open. */
  generation:
    | (Pick<NoteGeneration, "id" | "trigger" | "state"> & {
        startedAtMs: number;
        /** The server does not answer; the run goes on when it does. */
        waiting: boolean;
      })
    | null;
  /** The newest run failed, and no other run came after it. */
  failed: ReturnType<typeof failure> | null;
  /** The newest run found no text in the recordings, for example silence. */
  empty: boolean;
  /** No run has read a recording that has text here, or that the server has. */
  unread: boolean;
  producer: ProducerChoice;
}

export interface GenerationRequest {
  noteId: string;
  /** BCP 47, or "auto". */
  language: string;
  /** The view that the user saw; with edits, the user agreed to replace it. */
  replacesRevision?: number;
}

export interface NoteGenerationServiceOptions {
  transcripts: Pick<NoteTranscriptStore, "forNote">;
  /** Whether a language model can write a summary now. */
  languageModelStatus: () => Promise<NoteLanguageModel["status"]>;
  isSignedIn: () => boolean;
  producers: (
    report: ReportGeneration,
  ) => Record<GenerationProducer, NoteResultProducer>;
  /** Tells the open editors of a view that its text changed. */
  viewBodyChanged: (viewId: string) => void;
  /** Writes a title, as an edit of the user does, while the note has none. */
  setNoteTitleIfEmpty: (noteId: string, title: string) => void;
  /**
   * Uploads the changes that wait, and brings those of the server; ends also
   * when that fails.
   */
  syncNow: () => Promise<void>;
}

interface NoteGenerationEvents {
  changed: [{ noteId: string }];
}

/**
 * Owns the summary runs of meeting notes: starts the automatic ones, takes
 * the requests of the user, chooses the producer, and writes each result
 * into its view. A run waits for transcripts; it never makes or stops one.
 */
export class NoteGenerationService extends EventEmitter<NoteGenerationEvents> {
  private readonly producers: Record<GenerationProducer, NoteResultProducer>;
  private languageModel: NoteLanguageModel["status"] = "no_language_model";

  constructor(private readonly options: NoteGenerationServiceOptions) {
    super();
    this.producers = options.producers((generationId) =>
      this.onReport(generationId),
    );
  }

  static readonly Live: Layer.Layer<
    NoteGenerationServiceTag,
    never,
    | TranscriptionServiceTag
    | ModelServiceTag
    | SettingsServiceTag
    | AuthServiceTag
    | NoteRecordingServiceTag
    | NoteTranscriptStoreTag
    | SettingsSyncServiceTag
    | AppScopeTag
  > = Layer.effect(
    NoteGenerationServiceTag,
    Effect.gen(function* () {
      const transcriptionService = yield* TranscriptionServiceTag;
      const modelService = yield* ModelServiceTag;
      const settingsService = yield* SettingsServiceTag;
      const authService = yield* AuthServiceTag;
      const recordingService = yield* NoteRecordingServiceTag;
      const transcripts = yield* NoteTranscriptStoreTag;
      const syncService = yield* SettingsSyncServiceTag;
      const appScope = yield* AppScopeTag;
      const context = yield* Effect.context<never>();
      const notesService = NotesService.getInstance();

      const syncNow = () =>
        Effect.runPromiseWith(context)(syncService.flush()).catch(() =>
          syncService.wake(),
        );
      const service = new NoteGenerationService({
        transcripts,
        languageModelStatus: async () =>
          (await transcriptionService.noteLanguageModel()).status,
        isSignedIn: () => activeUserIdentity() !== null,
        producers: (report) => ({
          local: new LocalResultProducer({
            languageModel: transcriptionService,
            transcripts,
            report,
          }),
          cloud: new CloudResultProducer({
            api: new NotesApi({
              endpoint: notesEndpoint,
              auth: makeNoteAuth(authService),
              isSignedIn: (accountId) =>
                accountId !== null &&
                activeUserIdentity()?.scopeId === accountId,
            }),
            syncNow,
            report,
          }),
        }),
        viewBodyChanged: (viewId) => notesService.notifyViewBodyChange(viewId),
        setNoteTitleIfEmpty: (noteId, title) =>
          notesService.setTitleIfEmpty(noteId, title),
        syncNow,
      });

      const reconcileAll = () => void service.reconcileAll();
      const onTranscriptChanged = ({ noteId, kind }: NoteTranscriptChanged) => {
        if (kind === "state") void service.reconcile(noteId);
      };
      const onRecordingChanged = ({ noteId }: NoteRecordingRef) =>
        void service.reconcile(noteId);
      const onSelectionChanged = (
        _oldModelId: string | null,
        _newModelId: string | null,
        _reason: string,
        modelType: string,
      ) => {
        if (modelType === "language") reconcileAll();
      };
      const onDownloadComplete = (_modelId: string, model: Model) => {
        if (model.type === "language") reconcileAll();
      };
      const onNoteDeleted = ({ noteId }: { noteId: string }) =>
        service.emit("changed", { noteId });
      const onViewSaved = ({ noteId }: { noteId: string }) =>
        service.viewChanged(noteId);
      const onItemsSynced = (items: readonly SyncItemRef[]) => {
        for (const { collection, syncId } of items) {
          if (collection === "note_view")
            service.viewChanged(parseNoteViewSyncId(syncId).noteId);
        }
      };
      transcripts.on("changed", onTranscriptChanged);
      recordingService?.on("loaded", reconcileAll);
      recordingService?.on("capture-ended", onRecordingChanged);
      recordingService?.on("audio-sent", onRecordingChanged);
      modelService.on("selection-changed", onSelectionChanged);
      modelService.on("download-complete", onDownloadComplete);
      modelService.on("model-deleted", reconcileAll);
      settingsService.on("formatter-config-changed", reconcileAll);
      authService.on("authenticated", reconcileAll);
      notesService.on("note-deleted", onNoteDeleted);
      notesService.on("note-view-saved", onViewSaved);
      syncService.on("items-changed", onItemsSynced);
      yield* Scope.addFinalizer(
        appScope,
        Effect.sync(() => {
          transcripts.off("changed", onTranscriptChanged);
          recordingService?.off("loaded", reconcileAll);
          recordingService?.off("capture-ended", onRecordingChanged);
          recordingService?.off("audio-sent", onRecordingChanged);
          modelService.off("selection-changed", onSelectionChanged);
          modelService.off("download-complete", onDownloadComplete);
          modelService.off("model-deleted", reconcileAll);
          settingsService.off("formatter-config-changed", reconcileAll);
          authService.off("authenticated", reconcileAll);
          notesService.off("note-deleted", onNoteDeleted);
          notesService.off("note-view-saved", onViewSaved);
          syncService.off("items-changed", onItemsSynced);
          service.close();
        }),
      );
      // The rows of the recordings are right only after the service loaded.
      if (!recordingService || recordingService.isLoaded) reconcileAll();
      logger.main.info("Note generation service initialized");
      up("noteGenerationService");
      return service;
    }),
  );

  /**
   * Which producer writes the summary of a note, from where its transcripts
   * are. Cloud when every recording goes to the server; one local recording
   * makes the note local, and the local run reads all text that is here.
   */
  chooseProducer(
    noteId: string,
    recordings = this.options.transcripts.forNote(noteId),
  ): ProducerChoice {
    const no = (reason: Extract<ProducerChoice, { ok: false }>["reason"]) => ({
      ok: false as const,
      reason,
    });
    if (recordings.length === 0) {
      return no(
        getNoteView(summaryViewId(noteId))
          ? "transcript_on_other_device"
          : "not_meeting_note",
      );
    }
    const local = recordings.filter(isLocal);
    if (local.length === 0) {
      return this.options.isSignedIn()
        ? { ok: true, producer: "cloud" }
        : no("signed_out");
    }
    // Text that is here, or that this device can still make.
    const here = (item: NoteRecordingTranscript) =>
      item.transcript !== null ||
      (isLocal(item) && item.recording.audioState !== "deleted");
    if (!recordings.every(here)) return no("transcript_on_other_device");
    if (this.languageModel !== "ready") return no(this.languageModel);
    return recordings.some(hasSpeech)
      ? { ok: true, producer: "local" }
      : no("no_transcript");
  }

  /**
   * Brings the runs of a note in line with its transcripts. The only starter
   * of automatic work; safe to call at any time and again.
   */
  async reconcile(noteId: string): Promise<void> {
    const modelChanged = await this.refreshLanguageModel();
    // The page hears of it only when what it shows can be another thing.
    if (this.reconcileNote(noteId) || modelChanged) {
      this.emit("changed", { noteId });
    }
  }

  /** At app start, at sign-in, and when the language model changes. */
  async reconcileAll(): Promise<void> {
    const modelChanged = await this.refreshLanguageModel();
    for (const noteId of listMeetingNoteIds()) {
      if (this.reconcileNote(noteId) || modelChanged) {
        this.emit("changed", { noteId });
      }
    }
  }

  /** A request of the user. It ends the run of the view that is open. */
  async requestGeneration(request: GenerationRequest): Promise<void> {
    const { noteId, language, replacesRevision } = request;
    await this.refreshLanguageModel();
    const choice = this.chooseProducer(noteId);
    if (!choice.ok && choice.reason !== "no_transcript") {
      throw new Error(`A summary cannot be written: ${choice.reason}`);
    }
    const note = await getNoteById(noteId);
    if (!note) throw new Error("Note not found");
    const producer = choice.ok ? choice.producer : "local";
    const recordings = this.options.transcripts.forNote(noteId);
    let run: Pick<
      Parameters<typeof insertRun>[1],
      "inputs" | "state" | "replacesRevision" | "replacesSyncVersion"
    >;
    if (producer === "cloud") {
      run = {
        // The server reads its own text. A recording that is still uploading
        // keeps its automatic run.
        inputs: {
          transcripts: recordings
            .filter(({ recording }) => isAudioOnServer(recording))
            .map(({ recording, transcript }) => ({
              recordingId: recording.id,
              rev: transcript?.rev ?? 0,
            })),
        },
        state: "queued",
        replacesSyncVersion: await this.replacedVersion(
          noteId,
          replacesRevision,
        ),
      };
    } else {
      const waits = recordings.some(transcriptComes);
      const inputs = waits ? NO_INPUTS : readableInputs(recordings);
      if (!waits && inputs.transcripts.length === 0) {
        throw new Error("This note has no transcript to summarize");
      }
      const state = waits ? "waiting_transcript" : "queued";
      run = { inputs, state, replacesRevision };
    }
    const id = insertRun(noteId, {
      producer,
      trigger: "user",
      language,
      ...run,
    });
    // After the insert: an ended run makes no automatic run start meanwhile.
    this.cancelOpenRuns(noteId, (row) => row.id !== id);
    if (run.state === "queued") this.producers[producer].run(id);
    this.emit("changed", { noteId });
  }

  /** Ends a run. A transcript that is being made goes on. */
  cancel(generationId: string): void {
    const row = getNoteGeneration(generationId);
    if (row) this.producerOf(row).cancel(generationId);
  }

  /**
   * "Try again" on a failed run: a new run with the same transcripts.
   * replacesRevision: as in a GenerationRequest.
   */
  async retry(generationId: string, replacesRevision?: number) {
    const failed = getNoteGeneration(generationId);
    if (failed?.state !== "failed") return;
    const { noteId, producer, language } = failed;
    // The server reads the newest transcripts: this is a new request.
    if (producer === "cloud") {
      return this.requestGeneration({ noteId, language, replacesRevision });
    }
    const id = insertRun(noteId, {
      producer,
      // Also after an automatic run: the user asks for it now.
      trigger: "user",
      language,
      inputs: failed.inputs,
      replacesRevision,
      state: "queued",
    });
    this.cancelOpenRuns(noteId, (row) => row.id !== id);
    this.producerOf(failed).run(id);
    this.emit("changed", { noteId });
  }

  /** "Delete summary". Only the user can make a new one after it. */
  deleteView(noteId: string): void {
    const viewId = summaryViewId(noteId);
    // First the delete: no automatic run starts for the view then.
    deleteNoteView(viewId);
    this.cancelOpenRuns(noteId);
    this.options.viewBodyChanged(viewId);
    this.emit("changed", { noteId });
  }

  /**
   * The editor or a sync changed a summary. No automatic run can replace it.
   * The server keeps an edited summary itself, and its result brings the title.
   */
  viewChanged(noteId: string): void {
    if (userChangeOf(summaryViewId(noteId)) !== null) {
      this.cancelOpenRuns(
        noteId,
        (row) => row.trigger === "auto" && row.producer === "local",
      );
    }
    this.emit("changed", { noteId });
  }

  stateForNote(noteId: string): NoteSummaryState {
    const view = getNoteView(summaryViewId(noteId));
    const recordings = this.options.transcripts.forNote(noteId);
    const generations = listNoteGenerations(noteId);
    const open = generations.findLast(isOpenGeneration) ?? null;
    const newest = generations.at(-1);
    const written = view ? runOfText(view.id, view.generationId) : undefined;
    return {
      view: view && {
        id: view.id,
        language: view.language,
        edited: isEditedText(written, view.content),
        readOnly: isReadOnlyDoc(view),
        revision: view.revision,
      },
      generation: open && {
        id: open.id,
        trigger: open.trigger,
        state: open.state,
        startedAtMs: open.createdAtMs,
        waiting: this.producerOf(open).isWaiting(open.id),
      },
      failed: newest?.state === "failed" ? failure(newest) : null,
      empty: newest?.state === "empty",
      unread: recordings.some(
        (item) => hasUnreadText(item) || isUnreadOnServer(item),
      ),
      producer: this.chooseProducer(noteId, recordings),
    };
  }

  close(): void {
    for (const producer of Object.values(this.producers)) producer.close();
  }

  /** True when a row of the note changed, or a run started. */
  private reconcileNote(noteId: string): boolean {
    const generations = listNoteGenerations(noteId);
    let changed = false;
    for (const row of generations.filter(isNotApplied)) {
      if (this.apply(row)) changed = true;
    }

    const recordings = this.options.transcripts.forNote(noteId);
    const choice = this.chooseProducer(noteId, recordings);
    // With no speech in any transcript, the open runs still go on or end.
    if (!choice.ok && choice.reason !== "no_transcript") return changed;
    const open = generations.filter(isOpenGeneration);
    for (const row of open) {
      const producer = this.producerOf(row);
      if (row.state !== "waiting_transcript") {
        // After a restart of the app, the run starts again.
        if (!producer.isRunning(row.id)) producer.run(row.id);
      } else if (!recordings.some(transcriptComes)) {
        const inputs = readableInputs(recordings);
        // The transcript that the run waited for has no text to read.
        if (inputs.transcripts.length === 0) producer.cancel(row.id);
        else if (updateOpenGeneration(row.id, { state: "queued", inputs })) {
          producer.run(row.id);
        }
        changed = true;
      }
    }
    if (!choice.ok || open.length > 0) return changed;
    if (choice.producer === "cloud") {
      return this.startCloudAutoRun(noteId, recordings) || changed;
    }

    if (!recordings.some(hasUnreadText)) return changed;
    const viewId = summaryViewId(noteId);
    if (userChangeOf(viewId) !== null) return changed;
    const id = insertRun(noteId, {
      producer: "local",
      trigger: "auto",
      language: getNoteView(viewId)?.language ?? AUTO_LANGUAGE,
      inputs: readableInputs(recordings),
      state: "queued",
    });
    this.producers.local.run(id);
    return true;
  }

  /** A producer wrote its row: a result is applied, and the page is told. */
  private onReport(generationId: string): void {
    const row = getNoteGeneration(generationId);
    if (!row) return;
    // Also starts the run for a transcript or a recording that came while this
    // one ran.
    if (!isOpenGeneration(row)) this.reconcileNote(row.noteId);
    this.emit("changed", { noteId: row.noteId });
  }

  /** True when a row changed. */
  private apply(row: NoteGeneration): boolean {
    // A title that the user set stays.
    if (row.suggestedTitle)
      this.options.setNoteTitleIfEmpty(row.noteId, row.suggestedTitle);
    // The server wrote the result into the view, if the view takes it.
    if (row.producer === "cloud") {
      markRunHandled(row.id);
      return true;
    }
    const outcome = applyGenerationResult(row);
    if (outcome === "written") this.options.viewBodyChanged(row.viewId);
    return outcome !== "waiting";
  }

  /** only: the runs to end; all by default. */
  private cancelOpenRuns(
    noteId: string,
    only: (row: NoteGeneration) => boolean = () => true,
  ): void {
    for (const row of listNoteGenerations(noteId).filter(isOpenGeneration)) {
      if (only(row)) this.producerOf(row).cancel(row.id);
    }
  }

  /**
   * The automatic run after a recording whose audio the server has. One for
   * each recording; the server reads all recordings of the note. It runs also
   * for an edited or deleted summary: the server keeps that summary, and the
   * result brings the title. True when a run started.
   */
  private startCloudAutoRun(
    noteId: string,
    recordings: NoteRecordingTranscript[],
  ): boolean {
    const next = recordings.find(isUnreadOnServer);
    if (!next) return false;
    const id = insertRun(noteId, {
      producer: "cloud",
      trigger: "auto",
      language: getNoteView(summaryViewId(noteId))?.language ?? AUTO_LANGUAGE,
      inputs: { transcripts: [{ recordingId: next.recording.id, rev: 0 }] },
      state: "queued",
    });
    this.producers.cloud.run(id);
    return true;
  }

  /**
   * The sync version of the summary that a cloud run of the user replaces:
   * the text that the user sees, after its edits are uploaded. Null when the
   * server has no summary. replacesRevision: the text that the user saw.
   */
  private async replacedVersion(
    noteId: string,
    replacesRevision: number | undefined,
  ): Promise<number | null> {
    const viewId = summaryViewId(noteId);
    const revision = () => getNoteView(viewId)?.revision ?? null;
    const seen = replacesRevision ?? revision();
    if (serverViewState(viewId)?.waiting) await this.options.syncNow();
    const server = serverViewState(viewId);
    if (!server) throw new Error("Sign in to write a summary");
    if (server.waiting) {
      throw new Error("The summary is not synced yet. Try again when online.");
    }
    // For example an edit of another device, which the upload brought.
    if (revision() !== seen) {
      throw new Error("The summary changed. Look at it and try again.");
    }
    return server.version;
  }

  private producerOf({ producer }: Pick<NoteGeneration, "producer">) {
    return this.producers[producer as GenerationProducer];
  }

  /** True when a summary can be written now and could not before, or the reverse. */
  private async refreshLanguageModel(): Promise<boolean> {
    const before = this.languageModel;
    try {
      this.languageModel = await this.options.languageModelStatus();
    } catch (error) {
      logger.noteRecording.warn("Could not read the language model", {
        error,
      });
    }
    return this.languageModel !== before;
  }
}

const NO_INPUTS: NoteGenerationInputs = { transcripts: [] };

/** Writes the row of a new run of the summary of a note; gives its id. */
function insertRun(
  noteId: string,
  run: Omit<
    Parameters<typeof insertNoteGeneration>[0],
    "id" | "noteId" | "viewId" | "accountId"
  >,
): string {
  return insertNoteGeneration({
    ...run,
    id: randomUUID(),
    noteId,
    viewId: summaryViewId(noteId),
    accountId: noteOwnerAccountId(),
  }).id;
}

const isLocal = ({ recording }: NoteRecordingTranscript) =>
  recording.processing === "local";

/** The server has all audio of this cloud recording. */
const isAudioOnServer = ({
  processing,
  audioState,
}: Pick<NoteRecordingTranscript["recording"], "processing" | "audioState">) =>
  processing === "cloud" &&
  (audioState === "sent" || audioState === "uploaded");

/** The transcript is final and has speech. */
const hasSpeech = ({ transcript }: NoteRecordingTranscript) =>
  transcript?.state === "final" && transcript.outcome === "ok";

/** Its transcript here has text that no run has read yet. */
const hasUnreadText = (item: NoteRecordingTranscript) =>
  item.recording.summarizedAtMs === null && hasSpeech(item);

/** The server has it, and no run has read it yet. */
const isUnreadOnServer = ({ recording }: NoteRecordingTranscript) =>
  recording.summarizedAtMs === null && isAudioOnServer(recording);

/** This device still makes, or will make, the transcript of the recording. */
const transcriptComes = (item: NoteRecordingTranscript) =>
  isLocal(item) &&
  item.recording.audioState === "on_device" &&
  (item.transcript === null ||
    item.transcript.state === "running" ||
    item.transcript.state === "waiting_model");

const failure = ({ id, errorCode, errorText }: NoteGeneration) => ({
  id,
  code: errorCode,
  text: errorText,
});

/** A result that is done and not in its view yet. */
const isNotApplied = ({ state, appliedAtMs }: NoteGeneration) =>
  state === "done" && appliedAtMs === null;

/** The transcripts that a run reads now. */
function readableInputs(
  recordings: NoteRecordingTranscript[],
): NoteGenerationInputs {
  return {
    transcripts: recordings.flatMap((item) => {
      const { recording, transcript } = item;
      if (!transcript || transcript.lastSeq === 0) return [];
      const readable = isLocal(item)
        ? hasSpeech(item)
        : // Of a cloud recording: the final text, else the live text.
          true;
      return readable
        ? [{ recordingId: recording.id, rev: transcript.rev }]
        : [];
    }),
  };
}
