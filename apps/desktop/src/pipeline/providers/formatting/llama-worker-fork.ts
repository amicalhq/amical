// Worker process entry point for local language models (llama.cpp).
//
// Runs in its own process: llama.node has its own ggml copy and must not
// share a process with whisper.node. Packaged builds run this file from
// app.asar.unpacked on the bundled plain Node binary, which cannot read
// app.asar. Import nothing at runtime that the main process or another
// worker also imports: Rollup moves shared modules into a chunk that stays
// inside app.asar, and the worker then fails to start. Type-only imports
// are fine.
import { setImmediate, setTimeout } from "node:timers/promises";
import {
  Llama,
  type ChatOptions,
  type GenerateResult,
} from "@amical/llama-wrapper";

interface WorkerMessage {
  id: number;
  method: string;
  args: unknown[];
}

function log(message: string) {
  process.send?.({ type: "log", level: "info", message, args: [] });
}

let loaded: { path: string; llama: Llama } | null = null;
let chatStopped = false;
let chatHeld = false;

function loadedLlama(): Llama {
  if (!loaded) {
    throw new Error("Local language model is not loaded");
  }
  return loaded.llama;
}

function freeLoadedModel(): void {
  const current = loaded;
  loaded = null;
  current?.llama.free();
}

// The addon calls are synchronous. The parent sends one call at a time, and
// any call while a chat runs: it is handled between two steps of the chat.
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
    return loadedLlama().generate({ prompt, maxTokens });
  },

  async chat(
    options: ChatOptions,
    onPiece: (piece: string) => void,
  ): Promise<"eog" | "length" | "stopped"> {
    const llama = loadedLlama();
    // A character can come in several steps.
    const decoder = new TextDecoder();
    chatStopped = false;
    llama.startChat(options);
    while (!chatStopped) {
      if (chatHeld) {
        await setTimeout(20);
        continue;
      }
      const step = llama.stepChat();
      if (typeof step === "string") return step;
      const piece = step && decoder.decode(step, { stream: true });
      if (piece) onPiece(piece);
      await setImmediate();
    }
    return "stopped";
  },

  stopChat(): void {
    chatStopped = true;
  },

  holdChat(held: boolean): void {
    chatHeld = held;
  },

  freeChat(): void {
    loaded?.llama.freeChat();
  },

  countTokens(text: string): number {
    return loadedLlama().countTokens(text);
  },
};

process.on("message", async (message: WorkerMessage) => {
  const { id, method, args } = message;
  try {
    if (!(method in methods)) {
      throw new Error(`Unknown method: ${method}`);
    }
    const fn = methods[method as keyof typeof methods] as (
      ...args: unknown[]
    ) => unknown;
    const onPiece = (piece: string) => process.send!({ id, piece });
    process.send!({ id, result: await fn(...args, onPiece) });
  } catch (error) {
    process.send!({
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

log("Llama worker process started");
