import type {
  OpenTranscriptionSessionOptions,
  TranscribeContext,
  TranscribeParams,
  TranscriptionEngine,
  TranscriptionOutput,
  TranscriptionProviderSession,
} from "../../core/pipeline-types";
import { logger } from "../../../main/logger";
import { ModelService } from "../../../services/model-service";
import {
  SimpleForkWrapper,
  type WorkerFailureHandler,
} from "../../utils/simple-fork-wrapper";
// Decided here, not in the worker: the llama engine uses the same policy, and
// a worker must not import a module that the main process also imports.
import { resolveLocalGpuDecision } from "../../utils/local-gpu-policy";
import * as path from "path";
import {
  EngineDisposed,
  LocalTranscriptionFailed,
  LocalTranscriptionUnsupported,
  ModelMissing,
  WorkerInitFailed,
  isLocalWhisperError,
} from "../../../types/errors";
import { isLocalModelSupported } from "../../../utils/os-version";
import { extractSpeechFromVad } from "../../utils/vad-audio-filter";
import { buildWhisperPrompt } from "./whisper-prompt";
import { baseLanguageCode } from "../../../constants/languages";
import {
  localSpeechEngine,
  type LocalSpeechEngine,
} from "../../../constants/models";
import { Mutex } from "async-mutex";

/**
 * Whisper knows base languages only, so regional variants run as their base
 * (en-GB → en). Only large-v3 models have a Cantonese token; older models
 * decode Cantonese as Chinese.
 */
export const localWhisperLanguages = (
  languages: string[] | undefined,
  modelPath: string,
): string[] | undefined => {
  if (!languages) {
    return undefined;
  }
  const hasCantoneseToken = path.basename(modelPath).includes("large-v3");
  const codes = languages.map((code) => {
    const base = baseLanguageCode(code);
    return base === "yue" && !hasCantoneseToken ? "zh" : base;
  });
  return [...new Set(codes)];
};

const FRAME_SIZE = 512; // 32ms at 16kHz
const MIN_AUDIO_DURATION_MS = 500;
const MAX_SILENCE_DURATION_MS = 3000;
const SAMPLE_RATE = 16000;
const SPEECH_PROBABILITY_THRESHOLD = 0.2;

type LocalModel = {
  id: string;
  path: string;
  engine: LocalSpeechEngine;
};

/** What one window of a recording is decoded with. */
export interface TranscribeWindowContext {
  languages?: string[];
  vocabulary: string[];
  /** The text before this window, for continuity. */
  previousText?: string;
}

type WhisperSessionRuntime = {
  assertAvailable(): void;
  initialize(model: LocalModel): Promise<void>;
  transcribeAudio(
    model: LocalModel,
    audio: Float32Array,
    context: TranscribeContext,
  ): Promise<TranscriptionOutput>;
};

class WhisperProviderSession implements TranscriptionProviderSession {
  readonly name = "whisper-local";

  private frameBuffer: Float32Array[] = [];
  private frameBufferSpeechProbabilities: number[] = [];
  private currentSilenceFrameCount = 0;
  private initializationPromise: Promise<LocalModel> | null = null;
  private cancelled = false;

  constructor(
    readonly sessionId: string,
    private readonly model: Promise<LocalModel>,
    private readonly runtime: WhisperSessionRuntime,
  ) {}

  /**
   * Process one audio chunk. Buffering belongs to this session; the engine only
   * owns the shared worker and loaded model.
   */
  async transcribe(params: TranscribeParams): Promise<TranscriptionOutput> {
    if (this.cancelled) {
      return { text: "" };
    }

    this.runtime.assertAvailable();
    const model = await this.readyModel();
    if (!model || this.cancelled) {
      return { text: "" };
    }
    this.runtime.assertAvailable();

    const { audioData, speechProbability = 1, context } = params;
    this.frameBuffer.push(audioData);
    this.frameBufferSpeechProbabilities.push(speechProbability);

    const isSpeech = speechProbability > SPEECH_PROBABILITY_THRESHOLD;

    logger.transcription.debug(
      `Frame received - SpeechProb: ${speechProbability.toFixed(3)}, Buffer size: ${this.frameBuffer.length}, Silence count: ${this.currentSilenceFrameCount}`,
    );

    if (isSpeech) {
      this.currentSilenceFrameCount = 0;
    } else {
      this.currentSilenceFrameCount++;
    }

    if (!this.shouldTranscribe()) {
      return { text: "" };
    }

    return this.doTranscription(context, model);
  }

  /**
   * Flush only this session's buffered audio.
   */
  async flush(
    context: TranscribeContext,
    signal?: AbortSignal,
  ): Promise<TranscriptionOutput> {
    if (this.cancelled || signal?.aborted || this.frameBuffer.length === 0) {
      return { text: "" };
    }

    this.runtime.assertAvailable();
    const model = await this.readyModel();
    if (!model || this.cancelled || signal?.aborted) {
      return { text: "" };
    }
    this.runtime.assertAvailable();

    // The native decode cannot be interrupted mid-flight. The caller's
    // post-flush abort gate discards a result if cancellation arrives later.
    return this.doTranscription(context, model);
  }

  /**
   * Cancel this operation without touching another session or the shared model.
   */
  cancel(): void {
    this.cancelled = true;
    this.resetBuffers();
  }

  private ensureInitialized(): Promise<LocalModel> {
    if (!this.initializationPromise) {
      this.initializationPromise = this.model.then(async (model) => {
        if (!this.cancelled) {
          await this.runtime.initialize(model);
        }
        return model;
      });
    }
    return this.initializationPromise;
  }

  private async readyModel(): Promise<LocalModel | null> {
    try {
      return await this.ensureInitialized();
    } catch (error) {
      if (this.cancelled) {
        return null;
      }
      throw error;
    }
  }

  private async doTranscription(
    context: TranscribeContext,
    model: LocalModel,
  ): Promise<TranscriptionOutput> {
    try {
      const vadProbs = [...this.frameBufferSpeechProbabilities];
      const rawAudio = this.aggregateFrames();

      // Detach the admitted batch before the native call so later frames, if
      // any, start a fresh buffer.
      this.resetBuffers();

      const { audio: aggregatedAudio, segments: speechSegments } =
        extractSpeechFromVad(rawAudio, vadProbs);

      if (aggregatedAudio.length === 0) {
        logger.transcription.debug(
          "Skipping transcription - no speech detected by VAD filter",
        );
        return { text: "" };
      }

      logger.transcription.debug(
        `VAD filtered: ${rawAudio.length} → ${aggregatedAudio.length} samples (${speechSegments.length} speech segments, ${((aggregatedAudio.length / rawAudio.length) * 100).toFixed(0)}% kept)`,
      );

      logger.transcription.debug(
        `Starting transcription of ${aggregatedAudio.length} samples (${((aggregatedAudio.length / SAMPLE_RATE) * 1000).toFixed(0)}ms)`,
      );

      const result = await this.runtime.transcribeAudio(
        model,
        aggregatedAudio,
        context,
      );
      return this.cancelled ? { text: "" } : result;
    } catch (error) {
      if (this.cancelled) {
        return { text: "" };
      }
      logger.transcription.error("Transcription failed:", error);
      if (isLocalWhisperError(error)) {
        throw error;
      }
      throw new LocalTranscriptionFailed({
        message: `Local transcription failed: ${error instanceof Error ? error.message : error}`,
        cause: error,
      });
    }
  }

  private resetBuffers(): void {
    this.frameBuffer = [];
    this.frameBufferSpeechProbabilities = [];
    this.currentSilenceFrameCount = 0;
  }

  private shouldTranscribe(): boolean {
    const audioDurationMs =
      ((this.frameBuffer.length * FRAME_SIZE) / SAMPLE_RATE) * 1000;
    const silenceDurationMs =
      ((this.currentSilenceFrameCount * FRAME_SIZE) / SAMPLE_RATE) * 1000;

    if (
      audioDurationMs >= MIN_AUDIO_DURATION_MS &&
      silenceDurationMs > MAX_SILENCE_DURATION_MS
    ) {
      logger.transcription.debug(
        `Transcribing due to ${silenceDurationMs}ms of silence`,
      );
      return true;
    }

    if (audioDurationMs > 30000) {
      logger.transcription.debug(
        `Transcribing due to buffer size: ${audioDurationMs}ms`,
      );
      return true;
    }

    logger.transcription.debug("Not transcribing", {
      audioDurationMs,
      silenceDurationMs,
      frameBufferLength: this.frameBuffer.length,
      silenceFrameCount: this.currentSilenceFrameCount,
    });

    return false;
  }

  private aggregateFrames(): Float32Array {
    const totalLength = this.frameBuffer.reduce(
      (sum, frame) => sum + frame.length,
      0,
    );
    const aggregated = new Float32Array(totalLength);

    let offset = 0;
    for (const frame of this.frameBuffer) {
      aggregated.set(frame, offset);
      offset += frame.length;
    }

    return aggregated;
  }
}

/**
 * Long-lived local transcription engine for every local model family
 * (whisper.cpp and Parakeet).
 *
 * The engine owns the reusable worker and loaded model. Each opened session
 * owns its own audio/VAD buffers and cancellation state.
 */
export class WhisperProvider implements TranscriptionEngine {
  readonly name = "whisper-local";

  private readonly resourceMutex = new Mutex();
  private workerWrapper: SimpleForkWrapper | null = null;
  // Taken when the worker starts; used for each model the worker loads.
  private workerUseGpu = true;
  private disposed = false;
  private disposalPromise: Promise<void> | null = null;

  constructor(
    private readonly modelService: ModelService,
    private readonly onWorkerFailure: WorkerFailureHandler,
  ) {}

  openSession(
    options: OpenTranscriptionSessionOptions,
  ): TranscriptionProviderSession {
    this.assertNotDisposed();
    const model = this.resolveModel(options.modelId);
    // Resolution starts when the session opens, which pins null/default
    // selection too. The session still observes the rejection on first use.
    void model.catch(() => undefined);

    return new WhisperProviderSession(options.sessionId, model, {
      assertAvailable: () => this.assertNotDisposed(),
      initialize: (localModel) => this.initializeModel(localModel),
      transcribeAudio: (localModel, audio, context) =>
        this.transcribeAudio(localModel, audio, context),
    });
  }

  /**
   * Preload the model into the engine-owned worker.
   */
  async preloadModel(): Promise<void> {
    await this.initializeWhisper();
  }

  async warmup(): Promise<void> {
    await this.initializeWhisper();
  }

  /**
   * Initialize the currently selected model for warmup/preload callers.
   */
  async initializeWhisper(): Promise<void> {
    this.assertNotDisposed();
    const model = await this.resolveModel();
    await this.initializeModel(model);
  }

  /**
   * Decodes one piece of audio outside a session, with the selected local
   * model, else the best one that is downloaded. Gives the id of the model.
   */
  async transcribeWindow(
    audio: Float32Array,
    { languages, vocabulary, previousText }: TranscribeWindowContext,
  ): Promise<TranscriptionOutput & { modelId: string }> {
    this.assertNotDisposed();
    const model = await this.resolveModel();
    const output = await this.transcribeAudio(model, audio, {
      languages,
      vocabulary,
      aggregatedTranscription: previousText,
    });
    return { ...output, modelId: model.id };
  }

  private async initializeModel(model: LocalModel): Promise<void> {
    await this.resourceMutex.runExclusive(async () => {
      this.assertNotDisposed();
      await this.initializeWhisperResource(model);
    });
  }

  private async initializeWhisperResource(
    model: LocalModel,
  ): Promise<SimpleForkWrapper> {
    // On-device transcription requires macOS 15+ (the bundled bindings only
    // load there). Refuse before forking the worker so the native binding is
    // never loaded on an unsupported OS.
    if (!isLocalModelSupported()) {
      throw new LocalTranscriptionUnsupported({
        message: "Local transcription requires macOS 15 or later.",
      });
    }

    let worker = this.workerWrapper;
    if (!worker) {
      const gpu = await resolveLocalGpuDecision();
      this.workerUseGpu = gpu.useGpu;
      logger.transcription.info(
        `Initializing Whisper worker (local model GPU ${gpu.useGpu ? "enabled" : "disabled"}: ${gpu.reason})`,
      );

      worker = new SimpleForkWrapper(
        "whisper-worker-fork.js",
        this.onWorkerFailure,
        logger.transcription,
      );

      try {
        await worker.initialize();
        this.workerWrapper = worker;
      } catch (error) {
        try {
          await worker.terminate();
        } catch (terminationError) {
          logger.transcription.warn(
            "Failed to terminate Whisper worker after initialization error:",
            terminationError,
          );
        }
        // A fork/spawn failure IS a worker-init failure, on every path that
        // reaches it (session init and the transcribe-time auto-restart) —
        // the tagged pin records both recodes.
        if (isLocalWhisperError(error)) {
          throw error;
        }
        throw new WorkerInitFailed({
          message: `Whisper worker failed to start: ${error instanceof Error ? error.message : error}`,
          cause: error,
        });
      }
    }

    try {
      await worker.exec("initializeModel", [
        model.path,
        model.engine,
        this.workerUseGpu,
      ]);
    } catch (error) {
      if (this.workerWrapper === worker) {
        this.workerWrapper = null;
      }
      try {
        await worker.terminate();
      } catch (terminationError) {
        logger.transcription.warn(
          "Failed to terminate Whisper worker after model initialization error:",
          terminationError,
        );
      }
      logger.transcription.error("Failed to initialize:", error);
      if (isLocalWhisperError(error)) {
        throw error;
      }
      throw new WorkerInitFailed({
        message: `Local model initialization failed: ${error instanceof Error ? error.message : error}`,
        cause: error,
      });
    }

    return worker;
  }

  private async transcribeAudio(
    model: LocalModel,
    aggregatedAudio: Float32Array,
    context: TranscribeContext,
  ): Promise<TranscriptionOutput> {
    return this.resourceMutex.runExclusive(async () => {
      this.assertNotDisposed();
      const worker = await this.initializeWhisperResource(model);
      const initialPrompt = this.generateInitialPrompt(
        context.vocabulary,
        context.aggregatedTranscription,
        context.accessibilityContext,
      );

      const result = await worker.exec<TranscriptionOutput>("transcribeAudio", [
        aggregatedAudio,
        {
          // One language forces it; multiple drives constrained auto-detection
          // in the addon; empty/undefined means auto-detect.
          languages: localWhisperLanguages(context.languages, model.path),
          initial_prompt: initialPrompt,
          suppress_blank: true,
          suppress_non_speech_tokens: true,
          no_timestamps: false,
          format: "detail",
        },
      ]);

      logger.transcription.debug(
        `Transcription completed, length: ${result.text.length}`,
      );

      return result;
    });
  }

  private async resolveModel(modelId?: string | null): Promise<LocalModel> {
    const model = modelId
      ? (await this.modelService.getValidDownloadedModels())[modelId]
      : await this.modelService.getBestAvailableModel();

    if (!model?.localPath) {
      throw new ModelMissing({
        message: modelId
          ? `Selected local model is unavailable: ${modelId}`
          : "No local models available. Please download a model first.",
        modelId: modelId ?? undefined,
      });
    }

    return {
      id: model.id,
      path: model.localPath,
      engine: localSpeechEngine(model.id),
    };
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new EngineDisposed({
        message: "Whisper transcription engine has been disposed",
      });
    }
  }

  private generateInitialPrompt(
    vocabulary?: readonly string[],
    aggregatedTranscription?: string,
    accessibilityContext?: TranscribeContext["accessibilityContext"],
  ): string {
    const prompt = buildWhisperPrompt({
      vocabulary,
      previousTranscription: aggregatedTranscription,
      beforeText:
        accessibilityContext?.context?.textSelection?.preSelectionText,
    });

    if (prompt) {
      logger.transcription.debug(`Generated initial prompt: "${prompt}"`);
      return prompt;
    }

    logger.transcription.debug("Generated initial prompt: empty");
    return "";
  }

  dispose(): Promise<void> {
    if (this.disposalPromise) {
      return this.disposalPromise;
    }

    // Terminal from the moment disposal is requested. Queued resource work
    // will observe this after the current operation releases the mutex.
    this.disposed = true;
    this.disposalPromise = this.resourceMutex.runExclusive(async () => {
      const worker = this.workerWrapper;
      this.workerWrapper = null;
      if (!worker) {
        return;
      }

      try {
        await worker.exec("dispose", []);
      } catch (error) {
        logger.transcription.warn("Error disposing Whisper model:", error);
      }

      try {
        await worker.terminate();
        logger.transcription.debug("Worker terminated");
      } catch (error) {
        logger.transcription.warn("Error terminating Whisper worker:", error);
      }
    });

    return this.disposalPromise;
  }
}
