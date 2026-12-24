import type {
  AskEvent,
  AskRequest,
  AskToolOutput,
} from "@amical/api-contracts/apps/v1";
import type { AskError, AskErrorCode } from "../../types/ask";

export type AskQuestion = Omit<AskRequest, "rounds">;

export type AskAnswerEvent = Extract<
  AskEvent,
  { type: "text" | "activity" | "done" }
>;

/**
 * Answers a question. It runs the tools that the model asks for, and ends
 * after `done`, or throws an AskModelError.
 */
export type AskModel = (
  question: AskQuestion,
  options: {
    runTool: (name: string, input: unknown) => Promise<AskToolOutput>;
    signal: AbortSignal;
  },
) => AsyncIterable<AskAnswerEvent>;

export class AskModelError extends Error {
  readonly error: AskError;

  /** detail: for the log, so only codes. A provider can quote a note. */
  constructor(error: AskErrorCode | AskError, detail = "") {
    const value = typeof error === "string" ? { code: error } : error;
    super(`Ask model failed: ${value.code}${detail && ` (${detail})`}`);
    this.name = "AskModelError";
    this.error = value;
  }
}

/** A signal that also aborts when nothing is heard for this time. */
export function silenceLimit(ms: number | null, signal: AbortSignal) {
  if (ms === null) return { signal, heard: () => {}, stop: () => {} };
  const silence = new AbortController();
  const timer = setTimeout(
    () => silence.abort(new AskModelError("network", "silence")),
    ms,
  );
  return {
    signal: AbortSignal.any([signal, silence.signal]),
    heard: () => void timer.refresh(),
    stop: () => clearTimeout(timer),
  };
}
