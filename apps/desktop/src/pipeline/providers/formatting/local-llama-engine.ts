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
import { SimpleForkWrapper } from "../../utils/simple-fork-wrapper";
// Same GPU policy as local transcription (same ggml Metal backend).
import { resolveLocalGpuDecision } from "../../utils/local-gpu-policy";
import { extractFormattedText } from "./extract-formatted-text";
import { constructFormatterPrompt } from "./formatter-prompt";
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
  private idleTimer: NodeJS.Timeout | null = null;
  private disposed = false;
  private useGpu: Promise<boolean> | null = null;
  // Stop the worker (and free the model's ~3 GB) after this long without
  // use; null = keep it loaded.
  private idleUnloadMs: number | null =
    DEFAULT_LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES * MINUTE_MS;
  private readonly mutex = new Mutex();

  /** @param isBusy while true (e.g. during a recording), never unload. */
  constructor(private readonly isBusy: () => boolean = () => false) {}

  /** Load the model ahead of use, for example while the user speaks. */
  prewarm(model: LocalLlamaModel): Promise<void> {
    return this.mutex.runExclusive(async () => {
      if (this.disposed) {
        return;
      }
      this.clearIdleTimer();
      try {
        await this.loadModel(model);
      } catch (error) {
        await this.stopWorker();
        throw error;
      } finally {
        this.armIdleTimer();
      }
    });
  }

  formatter(model: LocalLlamaModel): FormattingProvider {
    return {
      name: "local-llama",
      format: (params) => this.format(model, params),
    };
  }

  /** Unload after this many idle minutes; 0 = keep the model loaded. */
  setIdleUnloadMinutes(minutes: number): void {
    this.idleUnloadMs = minutes > 0 ? minutes * MINUTE_MS : null;
    this.clearIdleTimer();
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

  private format(model: LocalLlamaModel, params: FormatParams) {
    return this.mutex.runExclusive(async () => {
      if (this.disposed) {
        throw new Error("Local language model engine is disposed");
      }
      this.clearIdleTimer();
      try {
        const worker = await this.loadModel(model);
        const { systemPrompt, userPrompt } = constructFormatterPrompt(
          params.context,
        );
        const prompt = buildLocalLlamaPrompt(
          model.chatFormat,
          systemPrompt,
          userPrompt(params.text),
        );
        const inputTokens = await worker.exec<number>("countTokens", [
          params.text,
        ]);
        const result = await worker.exec<GenerateResult>("generate", [
          prompt,
          outputTokenLimit(inputTokens),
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
      } catch (error) {
        // Start clean next time: the worker may have crashed or lost the model.
        await this.stopWorker();
        throw error;
      } finally {
        this.armIdleTimer();
      }
    });
  }

  /** Starts the worker if needed; the worker skips loading the same model. */
  private async loadModel(model: LocalLlamaModel): Promise<SimpleForkWrapper> {
    const worker = (this.worker ??= new SimpleForkWrapper(
      "llama-worker-fork.js",
    ));
    // Probed once: on Intel Macs this runs system_profiler.
    this.useGpu ??= resolveLocalGpuDecision().then((gpu) => {
      logger.pipeline.info(`Local language model GPU: ${gpu.reason}`);
      return gpu.useGpu;
    });
    await worker.exec("loadModel", [model.path, await this.useGpu]);
    return worker;
  }

  private async stopWorker(): Promise<void> {
    this.clearIdleTimer();
    const worker = this.worker;
    this.worker = null;
    await worker?.terminate();
  }

  private armIdleTimer(): void {
    if (this.disposed || !this.worker || this.idleUnloadMs === null) {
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
