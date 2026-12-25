import {
  endGeneration,
  getNoteGeneration,
  isOpenGeneration,
  updateOpenGeneration,
  type GenerationErrorCode,
} from "../../db/note-generations";
import { getNoteById } from "../../db/notes";
import type { NoteGeneration, ProviderErrorMessage } from "../../db/schema";
import { logger } from "../../main/logger";
import type { TranscriptionService } from "../transcription-service";
import { isContextOverflow } from "./language-model-client";
import type { NoteResultProducer, ReportGeneration } from "./result-producer";
import { clockMs, type RecordingClock } from "./recording-clock";
import { summarize } from "./summarizer";
import type { NoteTranscriptStore } from "./transcript-store";

const SEGMENT_PAGE = 500;

export interface LocalResultProducerOptions {
  languageModel: Pick<
    TranscriptionService,
    "noteLanguageModel" | "generateForNote"
  >;
  transcripts: Pick<NoteTranscriptStore, "forNote" | "segments">;
  report: ReportGeneration;
}

/** Writes the summary with the language model that is set on this device. */
export class LocalResultProducer implements NoteResultProducer {
  readonly mode = "local";
  /** Ends a call to a provider at once; the result of a local call is dropped. */
  private readonly runs = new Map<string, AbortController>();

  constructor(private readonly options: LocalResultProducerOptions) {}

  run(generationId: string): void {
    if (this.runs.has(generationId)) return;
    const abort = new AbortController();
    this.runs.set(generationId, abort);
    void this.execute(generationId, abort.signal)
      .catch((error) => {
        logger.noteRecording.error("Note summary run failed", {
          generationId,
          error,
        });
        this.fail(generationId, "model_failed");
      })
      .finally(() => {
        this.runs.delete(generationId);
        this.options.report(generationId);
      });
  }

  cancel(generationId: string): void {
    this.runs.get(generationId)?.abort();
    if (endGeneration(generationId, "cancelled")) {
      this.options.report(generationId);
    }
  }

  isRunning(generationId: string): boolean {
    return this.runs.has(generationId);
  }

  isWaiting(): boolean {
    return false;
  }

  close(): void {
    for (const abort of this.runs.values()) abort.abort();
  }

  private async execute(
    generationId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const { languageModel, report } = this.options;
    const row = getNoteGeneration(generationId);
    if (!row || !isOpenGeneration(row)) return;
    const model = await languageModel.noteLanguageModel();
    if (model.status !== "ready") {
      this.fail(generationId, model.status);
      return;
    }
    const { client } = model;
    // No row changed: the run ended, or its row is gone.
    if (
      !updateOpenGeneration(generationId, {
        state: "running",
        modelId: client.modelId,
      })
    ) {
      return;
    }
    report(generationId);

    const startedAt = Date.now();
    const log = {
      generationId,
      noteId: row.noteId,
      trigger: row.trigger,
      modelId: client.modelId,
    };
    try {
      const { content, suggestedTitle, call } = await summarize(
        {
          generate: (request) => languageModel.generateForNote(client, request),
        },
        {
          transcript: this.transcript(row),
          // What the user typed in the note.
          notes: (await getNoteById(row.noteId))?.content ?? "",
          language: row.language,
          signal,
        },
      );
      if (signal.aborted) return;
      endGeneration(generationId, "done", {
        resultContent: content,
        suggestedTitle,
      });
      logger.noteRecording.info("Note summary written", {
        ...log,
        ...call,
        ms: Date.now() - startedAt,
      });
    } catch (error) {
      // A call that the stop ended is not a failure of the run.
      if (signal.aborted) return;
      logger.noteRecording.error("Note summary model call failed", {
        ...log,
        error,
      });
      const { provider } = client;
      if (isContextOverflow(error)) {
        this.fail(generationId, "context_overflow");
      } else if (provider === null) {
        this.fail(generationId, "model_failed");
      } else {
        const { message } = error as Error;
        this.fail(generationId, "provider_failed", { provider, message });
      }
    }
  }

  private fail(
    generationId: string,
    errorCode: GenerationErrorCode,
    errorText?: ProviderErrorMessage,
  ): void {
    endGeneration(generationId, "failed", { errorCode, errorText });
  }

  /** The text of the transcripts that the run reads, recording by recording. */
  private transcript({ noteId, inputs }: NoteGeneration): string {
    const { transcripts } = this.options;
    const recordings = transcripts.forNote(noteId);
    const lines = inputs.transcripts.flatMap(({ recordingId, rev }) => {
      const recording = recordings.find(
        (item) => item.recording.id === recordingId,
      )!.recording;
      // One track can hold several voices, so its lines have no speaker.
      const labelled = recording.tracks.length > 1;
      const lines: string[] = [];
      for (let afterSeq = 0; ; ) {
        const page = transcripts.segments(recordingId, rev, {
          afterSeq,
          limit: SEGMENT_PAGE,
        });
        for (const { track, startMs, text } of page) {
          const speaker = track === "mic" ? "You" : "Others";
          lines.push(
            `[${clock(recording, startMs)}] ${labelled ? `${speaker}: ` : ""}${text.trim()}`,
          );
        }
        if (page.length < SEGMENT_PAGE) return lines;
        afterSeq = page.at(-1)!.seq;
      }
    });
    return lines.join("\n");
  }
}

/** The time of day of a place on the recording timeline, as "10:14". */
function clock(recording: RecordingClock, positionMs: number): string {
  const time = new Date(clockMs(recording, positionMs));
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(time.getHours())}:${two(time.getMinutes())}`;
}
