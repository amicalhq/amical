// Worker process entry point for local language models (llama.cpp).
//
// Runs in its own process: llama.node has its own ggml copy and must not
// share a process with whisper.node. Packaged builds run this file from
// app.asar.unpacked on the bundled plain Node binary, which cannot read
// app.asar. Import nothing at runtime that the main process or another
// worker also imports: Rollup moves shared modules into a chunk that stays
// inside app.asar, and the worker then fails to start. Type-only imports
// are fine.
import { Llama, type GenerateResult } from "@amical/llama-wrapper";

interface WorkerMessage {
  id: number;
  method: string;
  args: unknown[];
}

function log(message: string) {
  process.send?.({ type: "log", level: "info", message, args: [] });
}

let loaded: { path: string; llama: Llama } | null = null;

function freeLoadedModel(): void {
  const current = loaded;
  loaded = null;
  current?.llama.free();
}

// The addon calls are synchronous; the parent sends one call at a time.
const methods = {
  loadModel(modelPath: string, gpu: boolean): void {
    if (loaded?.path === modelPath) {
      return;
    }
    freeLoadedModel();
    const startedAt = Date.now();
    loaded = { path: modelPath, llama: new Llama(modelPath, { gpu }) };
    log(
      `Loaded local language model in ${Date.now() - startedAt} ms (GPU ${gpu ? "on" : "off"}): ${modelPath}`,
    );
  },

  generate(prompt: string, maxTokens: number): GenerateResult {
    if (!loaded) {
      throw new Error("Local language model is not loaded");
    }
    return loaded.llama.generate({ prompt, maxTokens });
  },

  countTokens(text: string): number {
    if (!loaded) {
      throw new Error("Local language model is not loaded");
    }
    return loaded.llama.countTokens(text);
  },
};

process.on("message", (message: WorkerMessage) => {
  const { id, method, args } = message;
  try {
    if (!(method in methods)) {
      throw new Error(`Unknown method: ${method}`);
    }
    const fn = methods[method as keyof typeof methods] as (
      ...args: unknown[]
    ) => unknown;
    process.send!({ id, result: fn(...args) });
  } catch (error) {
    process.send!({
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

log("Llama worker process started");
