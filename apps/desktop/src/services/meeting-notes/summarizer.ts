import {
  ContextOverflowError,
  type GenerateResult,
  type LanguageModelClient,
} from "./language-model-client";
import { splitTitle, summaryPrompt } from "./summary-prompt";

export interface SummarizeInput {
  /** The lines of the transcripts of the note in order. */
  transcript: string;
  /** The notes that the user typed, as Markdown. */
  notes: string;
  /** BCP 47, or "auto". */
  language: string;
  signal?: AbortSignal;
}

export interface Summary {
  content: string;
  suggestedTitle: string | null;
  call: Omit<GenerateResult, "text">;
}

/**
 * Writes the summary of a meeting in one model call. The model reads all of
 * the text and writes a complete summary, or this throws.
 */
export async function summarize(
  client: Pick<LanguageModelClient, "generate">,
  { signal, ...input }: SummarizeInput,
): Promise<Summary> {
  const { text, ...call } = await client.generate({
    ...summaryPrompt(input),
    signal,
  });
  if (call.stopReason === "length") {
    throw new ContextOverflowError("The model had no room for the summary");
  }
  const { title, body } = splitTitle(text);
  // For example, a model that used all its output to think.
  if (!body) throw new Error("The model wrote no summary");
  return { content: body, suggestedTitle: title, call };
}
