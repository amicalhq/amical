import type { GenerationProducer } from "../../db/note-generations";

/**
 * Writes the result of a summary run into its note_generations row. It
 * never makes a transcript and never writes a view.
 */
export interface NoteResultProducer {
  readonly mode: GenerationProducer;
  /** Starts or continues the run of this row. Same id twice = one run. */
  run(generationId: string): void;
  /** Stops the run at the next unit border. The row becomes "cancelled". */
  cancel(generationId: string): void;
  /** The run of this row goes on in this run of the app. */
  isRunning(generationId: string): boolean;
  /** The app ends. An open run continues in the next run of the app. */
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
        | "local_models_unsupported"
        | "signed_out"
        | "not_ready"
        | "no_transcript"
        | "transcript_on_other_device";
    };
