import { randomUUID } from "node:crypto";
import type { LanguageModel } from "ai";
import type { LocalLlamaEngine, LocalLlamaModel } from "./local-llama-engine";
import {
  buildGemma4Chat,
  GEMMA4_QUOTE,
  GEMMA4_THOUGHT,
} from "./local-llama-prompt";

export type SdkModel = Extract<LanguageModel, { specificationVersion: "v4" }>;
export type ChatCallOptions = Parameters<SdkModel["doStream"]>[0];
type ChatStream = Awaited<ReturnType<SdkModel["doStream"]>>["stream"];
type StreamPart = ChatStream extends ReadableStream<infer Part> ? Part : never;

// The addon reads 32 bits, and stops at the end of the context.
const NO_OUTPUT_LIMIT = 2 ** 31 - 1;
// The engine does not report them here.
const NO_USAGE = {
  inputTokens: {
    total: undefined,
    noCache: undefined,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};

/** A local model for the AI SDK, with tool calls. It can only stream. */
export function localLlamaChatModel(
  engine: LocalLlamaEngine,
  model: LocalLlamaModel,
): LanguageModel {
  return {
    specificationVersion: "v4",
    provider: "local-llama",
    modelId: model.chatFormat,
    supportedUrls: {},
    doGenerate: () => {
      throw new Error("A local chat model can only stream");
    },
    doStream: async (options) => ({
      stream: new ReadableStream<StreamPart>({
        async start(controller) {
          const prompt = buildGemma4Chat(options);
          const reply = readReply(prompt, (part) => controller.enqueue(part));
          try {
            const { stopReason } = await engine.chat(model, {
              prompt,
              maxTokens: options.maxOutputTokens ?? NO_OUTPUT_LIMIT,
              signal: options.abortSignal,
              onPiece: reply.add,
            });
            reply.end(stopReason);
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
      }),
    }),
  };
}

/** Turns what Gemma 4 writes into thoughts, text and tool calls. */
function readReply(prompt: string, send: (part: StreamPart) => void) {
  // The block that is being written.
  let block: { kind: "text" | "reasoning"; id: string } | null = null;
  let isThinking = false;
  // The text of a tool call that is being written.
  let call: string | null = null;
  let hasCalls = false;
  const endBlock = () => {
    if (block) send({ type: `${block.kind}-end`, id: block.id });
    block = null;
  };
  const write = (kind: "text" | "reasoning", delta: string) => {
    if (block?.kind !== kind) {
      endBlock();
      block = { kind, id: randomUUID() };
      send({ type: `${kind}-start`, id: block.id });
    }
    send({ type: `${kind}-delta`, id: block.id, delta });
  };
  const add = (piece: string) => {
    if (piece === "<|channel>") isThinking = true;
    else if (piece === "<channel|>") isThinking = false;
    else if (isThinking) write("reasoning", piece);
    else if (piece === "<|tool_call>") call = "";
    else if (call === null) write("text", piece);
    else if (piece !== "<tool_call|>") call += piece;
    else {
      endBlock();
      const toolCallId = randomUUID();
      send({ type: "tool-call", toolCallId, ...parseToolCall(call) });
      hasCalls = true;
      call = null;
    }
  };

  send({ type: "stream-start", warnings: [] });
  // The prompt can end in the middle of a thought.
  if (prompt.endsWith(GEMMA4_THOUGHT)) {
    isThinking = true;
    write("reasoning", "thought\n");
  }
  return {
    add,
    end: (stopReason: "eog" | "length") => {
      endBlock();
      const answered = stopReason === "length" ? "length" : "stop";
      const unified = hasCalls ? "tool-calls" : answered;
      const finishReason = { unified, raw: stopReason } as const;
      send({ type: "finish", finishReason, usage: NO_USAGE });
    },
  };
}

/**
 * A call as Gemma 4 writes it: call:get_note{noteId:<|"|>nt_1<|"|>}. The input
 * goes out as JSON; the SDK tells the model when it is not valid.
 */
function parseToolCall(text: string): { toolName: string; input: string } {
  const [, toolName = "", args = ""] =
    /^\s*call:(\w+)\s*([^]*)$/.exec(text) ?? [];
  const input = args
    .split(GEMMA4_QUOTE)
    // Every second part is a text value; names are only in the others.
    .map((part, index) =>
      index % 2 === 1
        ? JSON.stringify(part)
        : part.replace(/([{,]\s*)(\w+)\s*:/g, '$1"$2":'),
    )
    .join("");
  return { toolName, input };
}
