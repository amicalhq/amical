/** One call of a language model: plain text in, plain text out. */
export interface GenerateRequest {
  system: string;
  user: string;
  /** Ends a call to a provider. A local call runs to its end. */
  signal?: AbortSignal;
}

export interface GenerateResult {
  text: string;
  /** "length" = the text is cut: the model had no more room. */
  stopReason: "stop" | "length";
  /** As the model counted them; null = not reported. */
  inputTokens: number | null;
  outputTokens: number | null;
}

/**
 * The language model that writes a summary. The summary code knows only
 * this; the engines and providers are behind it.
 */
export interface LanguageModelClient {
  /** The selection key of the model. */
  readonly modelId: string;
  /** The model runs on this device, not at a provider. */
  readonly local: boolean;
  /** Throws when the prompt does not fit the context; it is never cut. */
  generate(request: GenerateRequest): Promise<GenerateResult>;
}

/** The language model for a summary now, or why there is none. */
export type NoteLanguageModel =
  | { status: "ready"; client: LanguageModelClient }
  | { status: "no_language_model" }
  | { status: "local_models_unsupported" };

/** The text and the summary do not fit the context of the model. */
export class ContextOverflowError extends Error {}

/** Only for the message to the user: engines and providers have no common code. */
export function isContextOverflow(error: unknown): boolean {
  if (error instanceof ContextOverflowError) return true;
  const { message, responseBody } = error as Partial<
    Record<"message" | "responseBody", string>
  >;
  return /context[ _](length|size|window)|prompt is too long/i.test(
    `${message} ${responseBody}`,
  );
}
