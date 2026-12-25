import { setTimeout as sleep } from "node:timers/promises";
import {
  NOTE_SKILL_IDS,
  type NoteGenerationCreateRequest,
} from "@amical/api-contracts/apps/v1";
import {
  endGeneration,
  getNoteGeneration,
  isOpenGeneration,
  updateOpenGeneration,
} from "../../db/note-generations";
import type { NoteGeneration } from "../../db/schema";
import { logger } from "../../main/logger";
import type { NotesApi } from "./notes-api";
import type { NoteResultProducer, ReportGeneration } from "./result-producer";

export const CLOUD_RUN_TIMINGS = {
  /** After a 202: the server has already waited, so ask again soon. */
  runningMs: 1000,
  /** After an error: this, doubled each time up to the max. */
  firstRetryMs: 1000,
  maxRetryMs: 60_000,
};

export interface CloudResultProducerOptions {
  api: Pick<NotesApi, "createGeneration">;
  /** Brings the text that the server wrote; ends also when that fails. */
  syncNow: () => Promise<void>;
  report: ReportGeneration;
  timings?: typeof CLOUD_RUN_TIMINGS;
}

/**
 * The summary of recordings that the server has. The server runs it and writes
 * the result into the view; this producer asks for the run until it ends, and
 * keeps its text and title. A run of a signed-out user waits for the sign-in.
 */
export class CloudResultProducer implements NoteResultProducer {
  readonly mode = "cloud";
  private readonly runs = new Map<string, AbortController>();
  /** The runs whose last request got no answer. */
  private readonly waiting = new Set<string>();

  constructor(private readonly options: CloudResultProducerOptions) {}

  run(generationId: string): void {
    if (this.runs.has(generationId)) return;
    const abort = new AbortController();
    this.runs.set(generationId, abort);
    void this.execute(generationId, abort.signal)
      .catch((error) => {
        if (abort.signal.aborted) return;
        logger.noteRecording.error("Cloud summary run failed", {
          generationId,
          error,
        });
        endGeneration(generationId, "failed");
      })
      .finally(() => {
        this.runs.delete(generationId);
        this.waiting.delete(generationId);
        this.options.report(generationId);
      });
  }

  /** The server goes on with the run; this device stops waiting for it. */
  cancel(generationId: string): void {
    this.runs.get(generationId)?.abort();
    if (endGeneration(generationId, "cancelled")) {
      this.options.report(generationId);
    }
  }

  isRunning(generationId: string): boolean {
    return this.runs.has(generationId);
  }

  isWaiting(generationId: string): boolean {
    return this.waiting.has(generationId);
  }

  close(): void {
    for (const abort of this.runs.values()) abort.abort();
  }

  private async execute(generationId: string, signal: AbortSignal) {
    const { api, syncNow, report, timings = CLOUD_RUN_TIMINGS } = this.options;
    let retryMs = timings.firstRetryMs;
    while (!signal.aborted) {
      const row = getNoteGeneration(generationId);
      if (!row || !isOpenGeneration(row)) return;
      if (row.state !== "running") {
        if (!updateOpenGeneration(generationId, { state: "running" })) return;
        report(generationId);
      }
      const answer = await api.createGeneration(
        row.accountId,
        row.noteId,
        runRequest(row),
        signal,
      );
      let waitMs = retryMs;
      switch (answer.kind) {
        case "unavailable":
          // The run goes on at the next sign-in.
          updateOpenGeneration(generationId, { state: "queued" });
          return;
        case "gone":
          endGeneration(generationId, "cancelled");
          return;
        case "refused":
          endGeneration(generationId, "failed", { errorCode: "refused" });
          return;
        case "retry":
          if (!this.waiting.has(generationId)) {
            this.waiting.add(generationId);
            report(generationId);
          }
          retryMs = Math.min(retryMs * 2, timings.maxRetryMs);
          break;
        case "run": {
          const { status, body, suggestedTitle, error } = answer.generation;
          if (status === "ready") {
            // The run ends only when its text is here. Else the page shows the
            // old text, or none, as if the run was over.
            await syncNow();
            endGeneration(generationId, "done", {
              resultContent: body?.content ?? "",
              suggestedTitle,
            });
            return;
          }
          if (status === "empty") {
            endGeneration(generationId, "empty");
            return;
          }
          if (status === "failed") {
            logger.noteRecording.warn("Cloud summary failed", {
              generationId,
              error,
            });
            endGeneration(generationId, "failed", {
              errorCode: error?.code,
              errorText: error?.localizedMessage,
            });
            return;
          }
          // Running, or a state that this version does not know.
          if (this.waiting.delete(generationId)) report(generationId);
          retryMs = timings.firstRetryMs;
          waitMs = timings.runningMs;
        }
      }
      // Ends with an error when the run is cancelled.
      await sleep(waitMs, undefined, { signal });
    }
  }
}

/** The same body for every request of a run. */
const runRequest = (row: NoteGeneration): NoteGenerationCreateRequest => ({
  generationId: row.id,
  skillId: NOTE_SKILL_IDS.summary,
  language: row.language,
  recordingId:
    row.trigger === "auto" ? row.inputs.transcripts[0]?.recordingId : undefined,
  replacesSyncVersion: row.replacesSyncVersion ?? undefined,
});
