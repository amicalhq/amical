import { loadNoteBody } from "../../db/note-body";
import {
  endGeneration,
  getNoteGeneration,
  isOpenGeneration,
  updateOpenGeneration,
  type GenerationErrorCode,
} from "../../db/note-generations";
import type { NoteGeneration } from "../../db/schema";
import { logger } from "../../main/logger";
import type { TranscriptionService } from "../transcription-service";
import type { NoteResultProducer, ReportGeneration } from "./result-producer";
import { AUTO_LANGUAGE } from "./summary-prompt";
import {
  summarize,
  type SummarizeResult,
  type SummaryLine,
} from "./summarizer";
import { clockMs, type RecordingClock } from "./recording-clock";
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

interface Run {
  /** Set to end the run at the next unit border. */
  stopped: boolean;
  /** Ends a call to a provider at once. */
  abort: AbortController;
}

/** Writes the summary with the language model that is set on this device. */
export class LocalResultProducer implements NoteResultProducer {
  readonly mode = "local";
  private readonly runs = new Map<string, Run>();

  constructor(private readonly options: LocalResultProducerOptions) {}

  run(generationId: string): void {
    if (this.runs.has(generationId)) return;
    const run: Run = { stopped: false, abort: new AbortController() };
    this.runs.set(generationId, run);
    void this.execute(generationId, run)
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
    this.stop(this.runs.get(generationId));
    if (endGeneration(generationId, "cancelled")) {
      this.options.report(generationId);
    }
  }

  isRunning(generationId: string): boolean {
    return this.runs.has(generationId);
  }

  close(): void {
    for (const run of this.runs.values()) this.stop(run);
  }

  private stop(run: Run | undefined): void {
    if (!run) return;
    run.stopped = true;
    run.abort.abort();
  }

  private async execute(generationId: string, run: Run): Promise<void> {
    const { languageModel, report } = this.options;
    const row = getNoteGeneration(generationId);
    if (!row || !isOpenGeneration(row)) return;
    const model = await languageModel.noteLanguageModel();
    if (model.status !== "ready") {
      this.fail(generationId, model.status);
      return;
    }
    const { client } = model;
    // A write that changes no row: the run ended, or its row is gone.
    const write = (patch: Parameters<typeof updateOpenGeneration>[1]) => {
      if (!updateOpenGeneration(generationId, patch)) run.stopped = true;
    };
    write({
      state: "running",
      step: "writing",
      modelId: client.modelId,
      attempts: row.attempts + 1,
    });
    if (run.stopped) return;
    report(generationId);

    const startedAt = Date.now();
    let calls = 0;
    const result = await summarize({
      client: {
        ...client,
        generate: (request) => languageModel.generateForNote(client, request),
      },
      lines: this.lines(row),
      notes: noteMarkdown(row.noteId),
      language: row.language,
      partials: row.partials ?? [],
      sameModel: row.modelId === client.modelId,
      shouldStop: () => run.stopped,
      signal: run.abort.signal,
      onPartials: (partials) => write({ partials }),
      onProgress: (part, parts) => {
        write({ progress: { part, parts } });
        report(generationId);
      },
      onCall: (call) => {
        calls += 1;
        logger.noteRecording.info("Note summary model call", {
          generationId,
          ...call,
        });
      },
    }).catch((error): SummarizeResult => {
      // A call that the stop ended is not a failure of the run.
      if (run.stopped) return { status: "stopped" };
      logger.noteRecording.error("Note summary model call failed", {
        generationId,
        modelId: client.modelId,
        error,
      });
      return {
        status: "failed",
        code: client.local ? "model_failed" : "provider_failed",
      };
    });
    if (result.status === "stopped") return;
    if (result.status === "failed") {
      this.fail(generationId, result.code);
    } else {
      endGeneration(generationId, "done", {
        resultContent: result.content,
        resultFormat: "markdown",
        suggestedTitle: result.suggestedTitle,
        resolvedLanguage:
          row.language === AUTO_LANGUAGE
            ? this.mainLanguage(row)
            : row.language,
      });
    }
    logger.noteRecording.info("Note summary run finished", {
      generationId,
      noteId: row.noteId,
      trigger: row.trigger,
      modelId: client.modelId,
      result: result.status === "done" ? "done" : result.code,
      calls,
      ms: Date.now() - startedAt,
    });
  }

  private fail(generationId: string, errorCode: GenerationErrorCode): void {
    endGeneration(generationId, "failed", { errorCode });
  }

  /** The text of the transcripts that the run reads, recording by recording. */
  private lines({ noteId, inputs }: NoteGeneration): SummaryLine[] {
    const { transcripts } = this.options;
    const recordings = transcripts.forNote(noteId);
    return inputs.transcripts.flatMap(({ recordingId, rev }) => {
      const recording = recordings.find(
        (item) => item.recording.id === recordingId,
      )?.recording;
      if (!recording) return [];
      // One track can hold several voices, so its lines have no speaker.
      const labelled = recording.tracks.length > 1;
      const lines: SummaryLine[] = [];
      for (let afterSeq = 0; ; ) {
        const page = transcripts.segments(recordingId, rev, {
          afterSeq,
          limit: SEGMENT_PAGE,
        });
        for (const { seq, track, startMs, text } of page) {
          const speaker = track === "mic" ? "You" : "Others";
          lines.push({
            recordingId,
            rev,
            seq,
            text: `[${clock(recording, startMs)}] ${labelled ? `${speaker}: ` : ""}${text.trim()}`,
          });
        }
        if (page.length < SEGMENT_PAGE) return lines;
        afterSeq = page.at(-1)!.seq;
      }
    });
  }

  /** The language that most of the transcripts of the run are in, if known. */
  private mainLanguage({ noteId, inputs }: NoteGeneration): string | null {
    const counts = new Map<string, number>();
    for (const { recording, transcript } of this.options.transcripts.forNote(
      noteId,
    )) {
      const language = transcript?.language;
      const read = inputs.transcripts.some(
        ({ recordingId }) => recordingId === recording.id,
      );
      if (!language || !read) continue;
      counts.set(
        language,
        (counts.get(language) ?? 0) + (recording.durationMs ?? 0),
      );
    }
    const [main] = [...counts].sort((a, b) => b[1] - a[1]);
    return main?.[0] ?? null;
  }
}

/** The time of day of a place on the recording timeline, as "10:14". */
function clock(recording: RecordingClock, positionMs: number): string {
  const time = new Date(clockMs(recording, positionMs));
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(time.getHours())}:${two(time.getMinutes())}`;
}

/** The notes that the user typed in the note. */
function noteMarkdown(noteId: string): string {
  const body = loadNoteBody(noteId);
  return body.status === "ready" ? body.markdown : "";
}
