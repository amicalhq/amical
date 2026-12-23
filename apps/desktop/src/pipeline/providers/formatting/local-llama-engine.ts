import { Mutex } from "async-mutex";
import { extractFormattedText } from "@amical/dictation-common-utils";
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

  /** @param isBusy while true (e.g. during a recording), never unload. */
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
      format: (params) =>
        this.withModel(model, (worker) => this.format(worker, model, params)),
    };
  }

  /**
   * One plain call: the text that the model writes for the prompt, with no
   * tags and no fallback. A prompt above the context size throws, and the
   * worker stops, so the caller counts the tokens first.
   */
  generate(
    model: LocalLlamaModel,
    request: { system: string; user: string; maxTokens: number },
  ): Promise<GenerateResult> {
    return this.withModel(model, (worker) =>
      worker.exec<GenerateResult>("generate", [
        buildLocalLlamaPrompt(
          model.chatFormat,
          request.system,
          request.user,
          "",
        ),
        request.maxTokens,
      ]),
    );
  }

  /** The number of tokens of a text for this model. */
  countTokens(model: LocalLlamaModel, text: string): Promise<number> {
    return this.withModel(model, (worker) =>
      worker.exec<number>("countTokens", [text]),
    );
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

  private async format(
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

    const extraction = extractFormattedText(
      LOCAL_LLAMA_PREFILL + result.text,
      params.text,
    );
    if (extraction.usedFallback) {
      logger.pipeline.warn(
        {
          reason: extraction.reason,
          rawResponseLength: result.text.length,
        },
        "Formatting XML extraction failed, returning original text",
      );
    }
    return extraction.text;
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
      if (this.isBusy()) {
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
