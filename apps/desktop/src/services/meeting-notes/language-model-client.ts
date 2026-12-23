/** One call of a language model: plain text in, plain text out. */
export interface GenerateRequest {
  system: string;
  user: string;
  maxOutputTokens: number;
  /** Ends a call to a provider. A local call runs to its end. */
  signal?: AbortSignal;
}

export interface GenerateResult {
  text: string;
  /** "length" = the output limit cut the text. */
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
  /**
   * Which input limits hold. "small" = a context of 8192 tokens (the local
   * model, and a provider whose context this app sets to that size).
   */
  readonly context: "small" | "large";
  /** The tokens of a text: counted by the model, or an estimate. */
  countTokens(text: string): Promise<number>;
  generate(request: GenerateRequest): Promise<GenerateResult>;
}

/** The language model for a summary now, or why there is none. */
export type NoteLanguageModel =
  | { status: "ready"; client: LanguageModelClient }
  | { status: "no_language_model" }
  | { status: "local_models_unsupported" };

/** For a model with no tokenizer in the app: no text has fewer characters per token. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 3);
