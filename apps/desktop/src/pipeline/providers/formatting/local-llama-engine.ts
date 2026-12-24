import path from "node:path";
import { Mutex } from "async-mutex";
import type { GenerateResult } from "@amical/llama-wrapper";
import type {
  FormatParams,
  FormattingProvider,
} from "../../core/pipeline-types";
import {
  DEFAULT_LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES,
  type LocalChatFormat,
} from "../../../constants/models";
import { logger } from "../../../main/logger";
import {
  SimpleForkWrapper,
  type WorkerFailureHandler,
} from "../../utils/simple-fork-wrapper";
import { readReply } from "./read-reply";
// Same GPU policy as local transcription (same ggml Metal backend).
import { resolveLocalGpuDecision } from "../../utils/local-gpu-policy";
import {
  LOCAL_LLAMA_PREFILL,
  buildLocalLlamaPrompt,
} from "./local-llama-prompt";

const MINUTE_MS = 60 * 1000;

/**
 * The formatted text is about as long as the input; the limit only stops a
 * runaway generation. The addon also caps it by the free context.
 */
function outputTokenLimit(inputTokens: number): number {
  return Math.max(256, Math.ceil(inputTokens * 1.15) + 64);
}

/** A Draft is new text, not the input reformatted: a fixed output limit. */
const DRAFT_OUTPUT_TOKENS = 1024;

/**
 * The context of a chat, apart from the one for formatting. It is made at the
 * first chat, and needs about 600 MB for Gemma 4 E2B.
 */
const LOCAL_CHAT_CONTEXT_TOKENS = 32_768;
/** The next question about the same notes comes in this time, or not soon. */
const CHAT_MEMORY_MS = 5 * MINUTE_MS;

export interface LocalLlamaModel {
  path: string;
  chatFormat: LocalChatFormat;
}

/**
 * Runs local language models in the llama worker process. One model is
 * loaded at a time, on prewarm or first use; calls run one after another.
 */
export class LocalLlamaEngine {
  private worker: SimpleForkWrapper | null = null;
  // Taken when the worker starts; used for each model the worker loads.
  private workerUseGpu = true;
  private idleTimer: NodeJS.Timeout | null = null;
  private disposed = false;
  // Stop the worker (and free the model's ~3 GB) after this long without
  // use; null = keep it loaded.
  private idleUnloadMs: number | null =
    DEFAULT_LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES * MINUTE_MS;
  private readonly mutex = new Mutex();
  private readonly chatMutex = new Mutex();
  private chatMemoryTimer: NodeJS.Timeout | null = null;

  /**
   * @param isBusy while true (e.g. during a recording), never unload, and
   * hold the chat. Call busyChanged() when it changes.
   */
  constructor(
    private readonly isBusy: () => boolean,
    private readonly onWorkerFailure: WorkerFailureHandler,
  ) {}

  /** Load the model ahead of use, for example while the user speaks. */
  prewarm(model: LocalLlamaModel): Promise<void> {
    return this.withModel(model, async () => {});
  }

  formatter(model: LocalLlamaModel): FormattingProvider {
    return {
      name: "local-llama",
      format: async (params) => {
        const reply = await this.withModel(model, (worker) =>
          this.generateReply(worker, model, params),
        );
        // Outside withModel: a bad reply is no reason to stop the worker.
        return readReply(reply, params, path.basename(model.path));
      },
    };
  }

  /**
   * One plain call: the text that the model writes for the prompt, with no
   * tags and no fallback. A prompt above the context size throws.
   */
  generate(
    model: LocalLlamaModel,
    request: { system: string; user: string },
  ): Promise<GenerateResult> {
    return this.withModel(model, (worker) =>
      worker.exec<GenerateResult>("generate", [
        buildLocalLlamaPrompt(
          model.chatFormat,
          request.system,
          request.user,
          "",
        ),
        // The addon reads 32 bits, and stops at the end of the context.
        2 ** 31 - 1,
      ]),
    );
  }

  /**
   * Writes the next part of a chat, piece by piece. Each special token is a
   * piece of its own. Other calls run between the pieces.
   */
  chat(
    model: LocalLlamaModel,
    request: {
      prompt: string;
      maxTokens: number;
      signal?: AbortSignal;
      onPiece: (piece: string) => void;
    },
  ): Promise<{ stopReason: "eog" | "length" }> {
    const { prompt, maxTokens, signal, onPiece } = request;
    return this.chatMutex.runExclusive(async () => {
      signal?.throwIfAborted();
      if (this.chatMemoryTimer) clearTimeout(this.chatMemoryTimer);
      const worker = await this.withModel(model, async (worker) => worker);
      signal?.throwIfAborted();
      this.busyChanged();
      const stop = () => void worker.exec("stopChat", []).catch(() => {});
      signal?.addEventListener("abort", stop);
      try {
        const contextTokens = LOCAL_CHAT_CONTEXT_TOKENS;
        const stopReason = await worker.exec<"eog" | "length">(
          "chat",
          [{ prompt, maxTokens, contextTokens }],
          onPiece,
        );
        signal?.throwIfAborted();
        return { stopReason };
      } catch (error) {
        if (!signal?.aborted) {
          logger.pipeline.error("Local chat failed", { error });
          await this.mutex.runExclusive(async () => {
            if (this.worker === worker) await this.stopWorker();
          });
        }
        throw error;
      } finally {
        signal?.removeEventListener("abort", stop);
        // A call to a worker that was stopped would start it again.
        if (this.worker === worker) {
          this.chatMemoryTimer = setTimeout(
            () => void worker.exec("freeChat", []).catch(() => {}),
            CHAT_MEMORY_MS,
          );
          this.chatMemoryTimer.unref();
        }
        this.armIdleTimer();
      }
    });
  }

  /** A dictation must not share the computer with a chat. */
  busyChanged(): void {
    if (this.worker && this.chatMutex.isLocked()) {
      void this.worker.exec("holdChat", [this.isBusy()]).catch(() => {});
    }
  }

  /** Unload after this many idle minutes; 0 = keep the model loaded. */
  setIdleUnloadMinutes(minutes: number): void {
    this.idleUnloadMs = minutes > 0 ? minutes * MINUTE_MS : null;
    this.armIdleTimer();
  }

  /** Stop the worker now, for example before the model file is deleted. */
  release(): Promise<void> {
    return this.mutex.runExclusive(() => this.stopWorker());
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.release();
  }

  /**
   * Run work with the model loaded, one call at a time. The idle timer is
   * paused during the work; on an error the worker is stopped, so the next
   * call starts clean (the worker may have crashed or lost the model).
   */
  private withModel<T>(
    model: LocalLlamaModel,
    work: (worker: SimpleForkWrapper) => Promise<T>,
  ): Promise<T> {
    return this.mutex.runExclusive(async () => {
      if (this.disposed) {
        throw new Error("Local language model engine is disposed");
      }
      this.clearIdleTimer();
      try {
        return await work(await this.loadModel(model));
      } catch (error) {
        await this.stopWorker();
        throw error;
      } finally {
        this.armIdleTimer();
      }
    });
  }

  private async generateReply(
    worker: SimpleForkWrapper,
    model: LocalLlamaModel,
    params: FormatParams,
  ): Promise<string> {
    const { systemPrompt, userPrompt, kind } = params.prompt;
    const prompt = buildLocalLlamaPrompt(
      model.chatFormat,
      systemPrompt,
      userPrompt(params.text),
    );
    const outputLimit =
      kind === "instruct"
        ? DRAFT_OUTPUT_TOKENS
        : outputTokenLimit(
            await worker.exec<number>("countTokens", [params.text]),
          );
    const result = await worker.exec<GenerateResult>("generate", [
      prompt,
      outputLimit,
    ]);
    logger.pipeline.debug("Local formatting timings", {
      promptTokens: result.promptTokens,
      promptMs: Math.round(result.promptMs),
      generatedTokens: result.generatedTokens,
      generateMs: Math.round(result.generateMs),
      stopReason: result.stopReason,
    });

    return LOCAL_LLAMA_PREFILL + result.text;
  }

  /** Starts the worker if needed; the worker skips loading the same model. */
  private async loadModel(model: LocalLlamaModel): Promise<SimpleForkWrapper> {
    if (!this.worker) {
      const gpu = await resolveLocalGpuDecision();
      this.workerUseGpu = gpu.useGpu;
      logger.pipeline.info(
        `Starting local language model worker (GPU ${gpu.useGpu ? "enabled" : "disabled"}: ${gpu.reason})`,
      );
      this.worker = new SimpleForkWrapper(
        "llama-worker-fork.js",
        this.onWorkerFailure,
        logger.pipeline,
      );
    }
    await this.worker.exec("loadModel", [model.path, this.workerUseGpu]);
    return this.worker;
  }

  private async stopWorker(): Promise<void> {
    this.clearIdleTimer();
    if (this.chatMemoryTimer) clearTimeout(this.chatMemoryTimer);
    const worker = this.worker;
    this.worker = null;
    await worker?.terminate();
  }

  /** (Re)start the idle timer; no timer without a worker or when kept loaded. */
  private armIdleTimer(): void {
    this.clearIdleTimer();
    if (!this.worker || this.idleUnloadMs === null) {
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.isBusy() || this.chatMutex.isLocked()) {
        this.armIdleTimer();
        return;
      }
      logger.pipeline.info("Unloading idle local language model");
      void this.release();
    }, this.idleUnloadMs);
    this.idleTimer.unref();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}
