import type { GenerationProducer } from "../../db/note-generations";

/**
 * Writes the result of a summary run into its note_generations row. It
 * never makes a transcript and never writes a view.
 */
export interface NoteResultProducer {
  readonly mode: GenerationProducer;
  /** Starts the run of this row. Same id twice = one run. */
  run(generationId: string): void;
  /** Stops the run and drops its result. The row becomes "cancelled". */
  cancel(generationId: string): void;
  /** The run of this row goes on in this run of the app. */
  isRunning(generationId: string): boolean;
  /** The server does not answer; the run asks again by itself. */
  isWaiting(generationId: string): boolean;
  /** The app ends. An open run starts again in the next run of the app. */
  close(): void;
}

/** A producer tells the coordinator that its row changed. */
export type ReportGeneration = (generationId: string) => void;

export type ProducerChoice =
  | { ok: true; producer: GenerationProducer }
  | {
      ok: false;
      reason:
        | "not_meeting_note"
        | "no_language_model"
        | "amical_cloud_selected"
        | "local_models_unsupported"
        | "signed_out"
        | "no_transcript"
        | "transcript_on_other_device";
    };
