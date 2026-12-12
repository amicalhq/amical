import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { Effect, Layer, Scope } from "effect";
import {
  dismissGenerationResult,
  getNoteGeneration,
  insertNoteGeneration,
  isOpenGeneration,
  listMeetingNoteIds,
  listNoteGenerations,
  updateOpenGeneration,
  type GenerationProducer,
  type GenerationTrigger,
} from "../../db/note-generations";
import { listNoteRecordings } from "../../db/note-recordings";
import {
  applyGenerationResult,
  deleteNoteView,
  getNoteView,
  isViewEdited,
  isViewReadOnly,
  SUMMARY_VIEW_KIND,
  summaryViewId,
} from "../../db/note-views";
import { getNoteById, getNoteTitle } from "../../db/notes";
import type {
  Model,
  NoteGeneration,
  NoteGenerationInputs,
} from "../../db/schema";
import { activeUserIdentity } from "../../db/settings-sync/active-state";
import { noteOwnerAccountId } from "../../db/settings-sync/notes";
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
  TranscriptionServiceTag,
} from "../../main/runtime/tags";
import type { NoteRecordingRef } from "../note-recording/service";
import NotesService, {
  type NoteDeleted,
  type NoteViewSaved,
} from "../notes-service";
import { CloudResultProducer } from "./cloud-producer";
import type { NoteLanguageModel } from "./language-model-client";
import { LocalResultProducer } from "./local-producer";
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
  } | null;
  /** The run of the view that is open. */
  generation:
    | (Pick<NoteGeneration, "id" | "trigger" | "state"> & {
        /** The model call that runs, of how many; null = none yet. */
        progress: NoteGeneration["progress"];
        startedAtMs: number;
      })
    | null;
  /** The newest run failed, and no other run came after it. */
  failed: { id: string; code: string | null } | null;
  /** A result that waits, because the user edited the summary. */
  update: Pick<NoteGeneration, "id"> | null;
  /** The title that came with the summary, for a note that still has forTitle. */
  suggestedTitle: { title: string; forTitle: string } | null;
  producer: ProducerChoice;
}

export interface GenerationRequest {
  noteId: string;
  /** "regenerate" is also the first summary that the user asks for. */
  trigger: Extract<GenerationTrigger, "regenerate" | "language">;
  /** BCP 47, or "auto". */
  language: string;
  /** The user said that the result can replace the edits. */
  confirmed?: boolean;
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
  /** Writes a title as an edit of the user does. */
  setNoteTitle: (noteId: string, title: string) => Promise<unknown>;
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
  /** Runs whose result can replace the edits of the user. */
  private readonly confirmed = new Set<string>();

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
      const appScope = yield* AppScopeTag;
      const notesService = NotesService.getInstance();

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
          cloud: new CloudResultProducer(report),
        }),
        viewBodyChanged: (viewId) => notesService.notifyViewBodyChange(viewId),
        setNoteTitle: (noteId, title) =>
          notesService.updateNote(noteId, { title }),
      });

      const reconcileAll = () => void service.reconcileAll();
      const onTranscriptChanged = ({ noteId, kind }: NoteTranscriptChanged) => {
        if (kind === "state") void service.reconcile(noteId);
      };
      const onCaptureEnded = ({ noteId }: NoteRecordingRef) =>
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
      const onNoteChanged = ({ noteId }: NoteDeleted | NoteViewSaved) =>
        service.emit("changed", { noteId });
      transcripts.on("changed", onTranscriptChanged);
      recordingService?.on("loaded", reconcileAll);
      recordingService?.on("capture-ended", onCaptureEnded);
      modelService.on("selection-changed", onSelectionChanged);
      modelService.on("download-complete", onDownloadComplete);
      modelService.on("model-deleted", reconcileAll);
      settingsService.on("formatter-config-changed", reconcileAll);
      authService.on("authenticated", reconcileAll);
      notesService.on("note-deleted", onNoteChanged);
      notesService.on("note-view-saved", onNoteChanged);
      yield* Scope.addFinalizer(
        appScope,
        Effect.sync(() => {
          transcripts.off("changed", onTranscriptChanged);
          recordingService?.off("loaded", reconcileAll);
          recordingService?.off("capture-ended", onCaptureEnded);
          modelService.off("selection-changed", onSelectionChanged);
          modelService.off("download-complete", onDownloadComplete);
          modelService.off("model-deleted", reconcileAll);
          settingsService.off("formatter-config-changed", reconcileAll);
          authService.off("authenticated", reconcileAll);
          notesService.off("note-deleted", onNoteChanged);
          notesService.off("note-view-saved", onNoteChanged);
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
   * are. Cloud only when the server has every recording; one local recording
   * makes the note local, and the local run reads all text that is here.
   */
  chooseProducer(noteId: string): ProducerChoice {
    const no = (reason: Extract<ProducerChoice, { ok: false }>["reason"]) => ({
      ok: false as const,
      reason,
    });
    const recordings = this.options.transcripts.forNote(noteId);
    if (recordings.length === 0) {
      return no(
        getNoteView(summaryViewId(noteId))
          ? "transcript_on_other_device"
          : "not_meeting_note",
      );
    }
    const local = recordings.filter(isLocal);
    if (local.length === 0) {
      return no(this.options.isSignedIn() ? "not_ready" : "signed_out");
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
    const { noteId, trigger, language, confirmed } = request;
    await this.refreshLanguageModel();
    const choice = this.chooseProducer(noteId);
    if (!choice.ok && choice.reason !== "no_transcript") {
      throw new Error(`A summary cannot be written: ${choice.reason}`);
    }
    const note = await getNoteById(noteId);
    if (!note) throw new Error("Note not found");
    const recordings = this.options.transcripts.forNote(noteId);
    const waits = recordings.some(transcriptComes);
    const inputs = waits ? NO_INPUTS : readableInputs(recordings, true);
    if (!waits && inputs.transcripts.length === 0) {
      throw new Error("This note has no transcript to summarize");
    }
    this.cancelOpenRuns(noteId);
    const producer = choice.ok ? choice.producer : "local";
    const id = insertRun(noteId, {
      producer,
      trigger,
      language,
      inputs,
      state: waits ? "waiting_transcript" : "queued",
      noteTitle: note.title,
    });
    if (confirmed) this.confirmed.add(id);
    if (!waits) this.producers[producer].run(id);
    this.emit("changed", { noteId });
  }

  /** Ends a run. A transcript that is being made goes on. */
  cancel(generationId: string): void {
    const row = getNoteGeneration(generationId);
    if (row) this.producerOf(row).cancel(generationId);
  }

  /** "Try again" on a failed run: a new run that keeps what the old one wrote. */
  retry(generationId: string): void {
    const failed = getNoteGeneration(generationId);
    if (failed?.state !== "failed") return;
    const { noteId, producer, trigger, language } = failed;
    const { inputs, modelId, partials, attempts, noteTitle } = failed;
    this.cancelOpenRuns(noteId);
    const id = insertRun(noteId, {
      producer,
      trigger,
      language,
      inputs,
      modelId,
      partials,
      attempts,
      noteTitle,
      state: "queued",
    });
    this.producerOf(failed).run(id);
    this.emit("changed", { noteId });
  }

  /**
   * "Delete summary". No automatic run writes it again for the recordings
   * that the note has now; a later recording gives a new summary.
   */
  deleteView(noteId: string): void {
    const viewId = summaryViewId(noteId);
    for (const generationId of deleteNoteView(viewId)) {
      for (const producer of Object.values(this.producers)) {
        producer.cancel(generationId);
      }
    }
    this.options.viewBodyChanged(viewId);
    this.emit("changed", { noteId });
  }

  /** "Update summary": the result that waits replaces the text of the user. */
  applyUpdate(generationId: string): void {
    const row = getNoteGeneration(generationId);
    if (!row) return;
    this.apply(row, true);
    this.emit("changed", { noteId: row.noteId });
  }

  /** "Dismiss" on a result that waits. */
  dismissUpdate(generationId: string): void {
    const row = getNoteGeneration(generationId);
    if (row && dismissGenerationResult(generationId)) {
      this.emit("changed", { noteId: row.noteId });
    }
  }

  /** "Use this title": writes the title that came with the summary. */
  async useSuggestedTitle(noteId: string): Promise<void> {
    const note = await getNoteById(noteId);
    const suggested = this.stateForNote(noteId).suggestedTitle;
    if (!note || !suggested || suggested.forTitle !== note.title) return;
    await this.options.setNoteTitle(noteId, suggested.title);
    this.emit("changed", { noteId });
  }

  stateForNote(noteId: string): NoteSummaryState {
    const view = getNoteView(summaryViewId(noteId));
    const generations = listNoteGenerations(noteId);
    const open = generations.findLast(isOpenGeneration) ?? null;
    const newest = generations.at(-1);
    const update = generations.findLast(waitsForUser) ?? null;
    const shown = generations.find(({ id }) => id === view?.generationId);
    return {
      view: view && {
        id: view.id,
        language: view.language,
        edited: isViewEdited(view),
        readOnly: isViewReadOnly(view),
      },
      generation: open && {
        id: open.id,
        trigger: open.trigger,
        state: open.state,
        progress: open.progress,
        startedAtMs: open.createdAtMs,
      },
      failed: newest?.state === "failed" ? failure(newest) : null,
      update: update && { id: update.id },
      suggestedTitle:
        shown?.suggestedTitle && shown.noteTitle !== null
          ? { title: shown.suggestedTitle, forTitle: shown.noteTitle }
          : null,
      producer: this.chooseProducer(noteId),
    };
  }

  close(): void {
    for (const producer of Object.values(this.producers)) producer.close();
  }

  /** True when a row of the note changed, or a run started. */
  private reconcileNote(noteId: string): boolean {
    const generations = listNoteGenerations(noteId);
    let changed = false;
    for (const row of generations.filter(waitsForUser)) {
      if (this.apply(row)) changed = true;
    }

    const choice = this.chooseProducer(noteId);
    // A run that the user asked for can read a transcript with little speech.
    if (!choice.ok && choice.reason !== "no_transcript") return changed;
    const recordings = this.options.transcripts.forNote(noteId);
    const open = generations.filter(isOpenGeneration);
    for (const row of open) {
      const producer = this.producerOf(row);
      if (row.state !== "waiting_transcript") {
        // After a restart of the app, the run goes on where it stopped.
        if (!producer.isRunning(row.id)) producer.run(row.id);
      } else if (!recordings.some(transcriptComes)) {
        const inputs = readableInputs(recordings, true);
        // The transcript that the run waited for has no text to read.
        if (inputs.transcripts.length === 0) producer.cancel(row.id);
        else if (updateOpenGeneration(row.id, { state: "queued", inputs })) {
          producer.run(row.id);
        }
        changed = true;
      }
    }
    if (!choice.ok || open.length > 0 || choice.producer !== "local") {
      return changed;
    }

    // A recording with a transcript that no run has read yet.
    const summarized = new Set(
      listNoteRecordings(noteId)
        .filter(({ summarizedAtMs }) => summarizedAtMs !== null)
        .map(({ id }) => id),
    );
    const needsSummary = recordings.some(
      (item) => hasSpeech(item) && !summarized.has(item.recording.id),
    );
    if (!needsSummary) return changed;
    const view = getNoteView(summaryViewId(noteId));
    const id = insertRun(noteId, {
      producer: "local",
      trigger: view ? "update" : "auto",
      language: view?.language ?? AUTO_LANGUAGE,
      inputs: readableInputs(recordings, false),
      state: "queued",
      noteTitle: getNoteTitle(noteId),
    });
    this.producers.local.run(id);
    return true;
  }

  /** A producer wrote its row: a result is applied, and the page is told. */
  private onReport(generationId: string): void {
    const row = getNoteGeneration(generationId);
    if (!row) return;
    // A result that covers too little is dropped, and a new run starts.
    if (waitsForUser(row)) this.reconcileNote(row.noteId);
    this.emit("changed", { noteId: row.noteId });
  }

  /** True when the result does not wait any more. */
  private apply(
    row: NoteGeneration,
    confirmed = this.confirmed.has(row.id),
  ): boolean {
    const outcome = applyGenerationResult(row.id, { confirmed });
    if (outcome === "held" || outcome === "none") return false;
    this.confirmed.delete(row.id);
    if (outcome === "written") this.options.viewBodyChanged(row.viewId);
    return true;
  }

  private cancelOpenRuns(noteId: string): void {
    for (const row of listNoteGenerations(noteId).filter(isOpenGeneration)) {
      this.producerOf(row).cancel(row.id);
    }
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
    "id" | "noteId" | "viewId" | "kind" | "accountId"
  >,
): string {
  return insertNoteGeneration({
    ...run,
    id: randomUUID(),
    noteId,
    viewId: summaryViewId(noteId),
    kind: SUMMARY_VIEW_KIND,
    accountId: noteOwnerAccountId(),
  }).id;
}

const isLocal = ({ recording }: NoteRecordingTranscript) =>
  recording.processing === "local";

/** The transcript is final and has enough speech for an automatic summary. */
const hasSpeech = ({ transcript }: NoteRecordingTranscript) =>
  transcript?.state === "final" && transcript.outcome === "ok";

/** This device still makes, or will make, the transcript of the recording. */
const transcriptComes = (item: NoteRecordingTranscript) =>
  isLocal(item) &&
  item.recording.audioState === "on_device" &&
  (item.transcript === null ||
    item.transcript.state === "running" ||
    item.transcript.state === "waiting_model");

const failure = ({ id, errorCode: code }: NoteGeneration) => ({ id, code });

/** A result that is done and not in its view. */
const waitsForUser = ({ state, appliedAtMs }: NoteGeneration) =>
  state === "done" && appliedAtMs === null;

/**
 * The transcripts that a run reads now. short: also a transcript with only
 * a little speech, which gets a summary only when the user asks.
 */
function readableInputs(
  recordings: NoteRecordingTranscript[],
  short: boolean,
): NoteGenerationInputs {
  return {
    transcripts: recordings.flatMap((item) => {
      const { recording, transcript } = item;
      if (!transcript || transcript.lastSeq === 0) return [];
      const readable = isLocal(item)
        ? hasSpeech(item) ||
          (short &&
            transcript.state === "final" &&
            transcript.outcome === "too_short")
        : // Of a cloud recording: the final text, else the live text.
          true;
      return readable
        ? [{ recordingId: recording.id, rev: transcript.rev }]
        : [];
    }),
  };
}
