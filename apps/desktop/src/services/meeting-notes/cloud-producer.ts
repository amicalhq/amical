import { endGeneration } from "../../db/note-generations";
import type { NoteResultProducer, ReportGeneration } from "./result-producer";

/**
 * The summary of recordings that the server has. The server part does not
 * exist yet: a run stays "queued".
 */
export class CloudResultProducer implements NoteResultProducer {
  readonly mode = "cloud";

  constructor(private readonly report: ReportGeneration) {}

  run(): void {}

  cancel(generationId: string): void {
    if (endGeneration(generationId, "cancelled")) this.report(generationId);
  }

  isRunning(): boolean {
    return false;
  }

  close(): void {}
}
