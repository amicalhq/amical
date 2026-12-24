import { loadBinding } from "./loader";

// Same default as packages/whisper-wrapper/src/index.ts.
function applyMetalDefaults(): void {
  if (process.platform !== "darwin" || process.arch !== "x64") {
    return;
  }

  // Intel Macs with discrete AMD GPUs can return degenerate output when
  // ggml Metal concurrency is enabled. Preserve explicit caller overrides.
  process.env.GGML_METAL_CONCURRENCY_DISABLE ??= "1";
}

applyMetalDefaults();

const binding = loadBinding();

export interface LlamaOptions {
  /** Offload all layers to the GPU (Metal/Vulkan). Default true. */
  gpu?: boolean;
}

export interface GenerateOptions {
  /** Prompt already in the model's chat format; special tokens are parsed. */
  prompt: string;
  /** Default 1024, capped by the free context. */
  maxTokens?: number;
}

export interface ChatOptions {
  /** As for generate(). */
  prompt: string;
  maxTokens: number;
  /** The size of the context; used when the first chat makes it. */
  contextTokens: number;
}

/**
 * What a step of a chat gave: the bytes of a token, which can be a part of a
 * character; null while the prompt is read; or why the chat ended.
 */
export type ChatStep = Uint8Array | null | "eog" | "length";

export interface GenerateResult {
  text: string;
  promptTokens: number;
  generatedTokens: number;
  promptMs: number;
  generateMs: number;
  stopReason: "eog" | "length";
}

/** A llama.cpp model and context. Calls are synchronous: use a worker. */
export class Llama {
  private ctx: unknown;

  /** Loads the GGUF file and creates the context. */
  constructor(modelPath: string, opts?: LlamaOptions) {
    this.ctx = binding.init({ model: modelPath, ...opts });
  }

  /** One greedy completion from an empty context. */
  generate(options: GenerateOptions): GenerateResult {
    return binding.generate(this.ctx, options);
  }

  /**
   * Starts a chat, in place of the one before. It has its own context, so
   * generate() can run between its steps. The start that the prompt shares
   * with the chat before it is not read again.
   */
  startChat({ prompt, maxTokens, contextTokens }: ChatOptions): void {
    binding.chatStart(this.ctx, prompt, maxTokens, contextTokens);
  }

  /** Frees the context of the chat; the next chat makes it again. */
  freeChat(): void {
    binding.chatFree(this.ctx);
  }

  /** Does a short piece of the work of the chat. */
  stepChat(): ChatStep {
    return binding.chatStep(this.ctx);
  }

  /** Number of tokens in text, without special tokens. */
  countTokens(text: string): number {
    return binding.countTokens(this.ctx, text);
  }

  free(): void {
    binding.free(this.ctx);
  }
}
