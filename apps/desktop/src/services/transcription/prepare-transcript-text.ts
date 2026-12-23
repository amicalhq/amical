import {
  formatForInsertion,
  hasTextToFormat,
  insertionLanguageOptions,
  normalizeTranscriptionBoundaries,
} from "@amical/dictation-common-utils";
import type { FormattingProvider } from "../../pipeline/core/pipeline-types";
import {
  createRemoteFormattingProvider,
  type RemoteFormattingProviderType,
} from "../../pipeline/providers/formatting/remote-formatting-provider-registry";
import { PROVIDER_TYPES } from "../../constants/provider-types";
import { findAvailableLanguageModel } from "../../constants/models";
import type { Model } from "../../db/schema";
import type { FormatterConfig } from "../../types/formatter";
import type {
  LocalLlamaEngine,
  LocalLlamaModel,
} from "../../pipeline/providers/formatting/local-llama-engine";
import {
  buildFormatterPrompt,
  cursorText,
} from "../../pipeline/providers/formatting/formatter-prompt";
import { logger } from "../../main/logger";
import { countWords } from "../../utils/dictation-stats";
import {
  findModelBySelectionValue,
  getModelSelectionKey,
  getSpeechModelSelectionKey,
  isAmicalCloudSelectionValue,
} from "../../utils/model-selection";
import { applyTextReplacements } from "../../utils/text-replacement";
import type { ModelService } from "../model-service";
import type { SettingsService } from "../settings-service";
import type { DictationContext } from "./types";
import {
  activityModelForEndpointProvider,
  activityModelForProvider,
  type ActivityModel,
} from "../../types/activity";

export type FormattingProviderFactory = (
  settingsService: SettingsService,
  model: Model,
) => Promise<FormattingProvider | null>;

export interface PrepareTranscriptTextDependencies {
  settingsService: SettingsService;
  modelService: Pick<ModelService, "getSyncedProviderModels">;
  createFormattingProvider: FormattingProviderFactory;
}

export interface PrepareTranscriptTextInput {
  text: string;
  usedCloudProvider: boolean;
  context: DictationContext;
  detectedLanguage?: string | null;
}

export interface PreparedTranscriptText {
  text: string;
  language: string;
  detectedLanguage?: string;
  wordCount: number;
  formattingUsed: boolean;
  formattingModel?: string;
  formattingDuration?: number;
  formattingActivity?: ActivityModel;
}

type LanguageModelDependencies = Pick<
  PrepareTranscriptTextDependencies,
  "settingsService" | "modelService"
>;

/**
 * The language model of a feature: its own model (override), or else the
 * default language model. When the default is Amical Cloud, this is the last
 * other default, as switching back from Amical Cloud does.
 */
export async function resolveLanguageModel(
  dependencies: LanguageModelDependencies,
  formatterConfig: FormatterConfig | null,
  override?: string,
): Promise<{ modelId?: string; model?: Model }> {
  const modelId =
    override ??
    (isAmicalCloudSelectionValue(formatterConfig?.modelId)
      ? formatterConfig?.fallbackModelId
      : formatterConfig?.modelId);
  if (!modelId) {
    return {};
  }
  const allModels = await dependencies.modelService.getSyncedProviderModels();
  return {
    modelId,
    model: findModelBySelectionValue(
      allModels.filter((entry) => entry.type === "language"),
      modelId,
    ),
  };
}

/** The file and chat format of a downloaded local model; null = not here. */
export function localLlamaModelFor(
  model: Model | undefined,
): LocalLlamaModel | null {
  if (model?.providerType !== PROVIDER_TYPES.localLlama) {
    return null;
  }
  const chatFormat = findAvailableLanguageModel(model.id)?.chatFormat;
  return model.localPath && chatFormat
    ? { path: model.localPath, chatFormat }
    : null;
}

/** The downloaded local model that formatting will use, if any. */
export async function findLocalFormattingModel(
  dependencies: LanguageModelDependencies,
): Promise<LocalLlamaModel | null> {
  const formatterConfig =
    await dependencies.settingsService.getFormatterConfig();
  if (
    !formatterConfig?.enabled ||
    isAmicalCloudSelectionValue(formatterConfig.modelId)
  ) {
    return null;
  }
  const { model } = await resolveLanguageModel(dependencies, formatterConfig);
  return localLlamaModelFor(model);
}

/** The downloaded local model that formatting or Draft will use, if any. */
export async function findLocalLanguageModelInUse(
  dependencies: LanguageModelDependencies,
  usesCloudSpeech: boolean,
): Promise<LocalLlamaModel | null> {
  return (
    (await findLocalFormattingModel(dependencies)) ??
    localLlamaModelFor(
      (await resolveDraftWriter(dependencies, usesCloudSpeech)).model,
    )
  );
}

/**
 * Whether the session is a Draft that a language model writes. If Amical
 * Cloud transcribes, it also writes the Draft, unless Draft has its own model.
 */
export function isModelDraft(
  {
    isInstruct,
    draftModelId,
  }: Pick<DictationContext, "isInstruct" | "draftModelId">,
  usedCloudProvider: boolean,
): boolean {
  return isInstruct && (!usedCloudProvider || draftModelId !== undefined);
}

/** What will write the next Draft: Amical Cloud, or a language model if any. */
async function resolveDraftWriter(
  dependencies: LanguageModelDependencies,
  usesCloudSpeech: boolean,
): Promise<{ byCloud: boolean; model?: Model }> {
  const { draft } = await dependencies.settingsService.getModelOverrides();
  if (
    !isModelDraft({ isInstruct: true, draftModelId: draft }, usesCloudSpeech)
  ) {
    return { byCloud: true };
  }
  const { model } = await resolveLanguageModel(
    dependencies,
    await dependencies.settingsService.getFormatterConfig(),
    draft,
  );
  return { byCloud: false, model };
}

/**
 * Whether a Draft can be written: by Amical Cloud, or by a language model
 * whose formatter can be made (a local model is downloaded, a provider has
 * its settings), whether formatting is on or off.
 */
export async function canWriteDraft(
  dependencies: PrepareTranscriptTextDependencies,
  usesCloudSpeech: boolean,
): Promise<boolean> {
  const { byCloud, model } = await resolveDraftWriter(
    dependencies,
    usesCloudSpeech,
  );
  if (byCloud) {
    return true;
  }
  return (
    model !== undefined &&
    (await dependencies.createFormattingProvider(
      dependencies.settingsService,
      model,
    )) !== null
  );
}

/** Creates the formatter of a language model: a local model runs on the
 * llama engine, the others call their provider. */
export function formattingProviderFactory(
  localLlama: Pick<LocalLlamaEngine, "formatter">,
): FormattingProviderFactory {
  return async (settingsService, model) => {
    if (model.providerType !== PROVIDER_TYPES.localLlama) {
      return createRemoteFormattingProvider(
        settingsService,
        model.providerType as RemoteFormattingProviderType,
        model.id,
      );
    }
    const localModel = localLlamaModelFor(model);
    return localModel ? localLlama.formatter(localModel) : null;
  };
}

/** A failed Draft throws: the spoken instruction is not a Draft. */
async function formatWithProvider(
  provider: FormattingProvider,
  text: string,
  context: DictationContext,
  isDraft: boolean,
): Promise<{ text: string; duration: number } | null> {
  const startedAt = performance.now();

  try {
    const prompt = await buildFormatterPrompt({
      isInstruct: isDraft,
      vocabulary: context.vocabulary,
      accessibilityContext: context.accessibilityContext,
    });
    const formattedText = await provider.format({ text, prompt });
    const duration = performance.now() - startedAt;

    logger.transcription.info("Text formatted successfully", {
      originalLength: text.length,
      formattedLength: formattedText.length,
      formattingDuration: duration,
    });

    return { text: formattedText, duration };
  } catch (error) {
    if (isDraft) {
      throw error;
    }
    logger.transcription.error("Formatting failed, using unformatted text", {
      error,
    });
    return null;
  }
}

export async function prepareTranscriptText(
  input: PrepareTranscriptTextInput,
  dependencies: PrepareTranscriptTextDependencies,
): Promise<PreparedTranscriptText> {
  let text = input.text;
  let formattingUsed = false;
  let formattingModel: string | undefined;
  let formattingDuration: number | undefined;
  let formattingActivity: ActivityModel | undefined;

  const formatterConfig =
    await dependencies.settingsService.getFormatterConfig();
  // A language model writes the Draft from the transcribed instruction, also
  // with formatting off. A Draft that Amical Cloud wrote is finished text.
  const { isInstruct, draftModelId } = input.context;
  const modelDraft = isModelDraft(input.context, input.usedCloudProvider);
  // Amical Cloud fits its own text to the cursor, not what a model made of it.
  let fitToCursor = !input.usedCloudProvider;

  if (!modelDraft && !formatterConfig?.enabled) {
    logger.transcription.debug("Formatting skipped: disabled in config");
  } else if (!hasTextToFormat(text)) {
    logger.transcription.debug("Formatting skipped: empty transcription");
  } else if (
    !modelDraft &&
    (isInstruct || isAmicalCloudSelectionValue(formatterConfig?.modelId))
  ) {
    if (!input.usedCloudProvider) {
      logger.transcription.warn(
        "Formatting skipped: Amical Cloud formatting requires cloud transcription",
      );
    } else {
      formattingUsed = true;
      formattingModel = getSpeechModelSelectionKey("amical-cloud");
      formattingActivity = activityModelForProvider(
        PROVIDER_TYPES.amical,
        "amical-cloud",
      );
    }
  } else {
    const { modelId, model } = await resolveLanguageModel(
      dependencies,
      formatterConfig,
      modelDraft ? draftModelId : undefined,
    );
    if (!modelId) {
      logger.transcription.debug("Formatting skipped: no formatting model");
    } else {
      if (!model) {
        logger.transcription.warn("Formatting skipped: model not found", {
          modelId,
        });
      } else if (model.providerType !== PROVIDER_TYPES.localWhisper) {
        const activityEndpoint =
          model.providerType === PROVIDER_TYPES.ollama
            ? (await dependencies.settingsService.getOllamaConfig())?.url
            : model.providerType === PROVIDER_TYPES.openAICompatible
              ? (await dependencies.settingsService.getOpenAICompatibleConfig())
                  ?.baseURL
              : undefined;
        const provider = await dependencies.createFormattingProvider(
          dependencies.settingsService,
          model,
        );

        if (!provider) {
          logger.transcription.warn(
            "Formatting skipped: provider config missing",
            {
              provider: model.provider,
            },
          );
        } else {
          logger.transcription.info("Starting formatting", {
            provider: model.provider,
            model: model.id,
            draft: modelDraft,
          });
          const result = await formatWithProvider(
            provider,
            text,
            input.context,
            modelDraft,
          );
          if (result) {
            text = result.text;
            formattingDuration = result.duration;
            formattingUsed = true;
            fitToCursor = true;
            formattingModel = getModelSelectionKey(
              model.providerInstanceId,
              model.type,
              model.id,
            );
            if (model.providerType === PROVIDER_TYPES.localLlama) {
              formattingActivity = activityModelForProvider(
                PROVIDER_TYPES.localLlama,
                model.id,
              );
            } else if (
              model.providerType === PROVIDER_TYPES.ollama ||
              model.providerType === PROVIDER_TYPES.openAICompatible
            ) {
              formattingActivity = activityModelForEndpointProvider(
                model.providerType,
                model.id,
                activityEndpoint,
              );
            } else {
              formattingActivity = activityModelForProvider(
                PROVIDER_TYPES.openRouter,
                model.id,
              );
            }
          }
        }
      } else {
        logger.transcription.warn("Formatting skipped: unsupported provider", {
          provider: model.provider,
        });
      }
    }
    if (modelDraft && !formattingUsed) {
      throw new Error("No language model available to write the Draft");
    }
  }

  const language = singleRequestedLanguage(input.context.languages);
  const detectedLanguage = sanitizeDetectedLanguage(input.detectedLanguage);
  const cursor = cursorText(input.context.accessibilityContext);
  // Fit the text to the cursor (case, end punctuation, edge spacing) before
  // the replacements, as Amical Cloud does on the server for its text.
  if (fitToCursor) {
    text = formatForInsertion({
      text,
      ...cursor,
      ...insertionLanguageOptions(
        // A Draft is generated text, maybe in another language.
        input.context.isInstruct ? undefined : (detectedLanguage ?? language),
        input.context.vocabulary,
      ),
    }).text;
  }

  const textBeforeReplacements = text;
  if (input.context.replacements.size > 0) {
    const beforeReplacements = text;
    text = applyTextReplacements(text, input.context.replacements);
    if (beforeReplacements !== text) {
      logger.transcription.info("Applied vocabulary replacements", {
        replacementCount: input.context.replacements.size,
        originalLength: beforeReplacements.length,
        newLength: text.length,
      });
      // A replacement at an edge changes what the edge spacing must be.
      if (fitToCursor) {
        text = normalizeTranscriptionBoundaries(
          text,
          cursor.beforeText,
          cursor.afterText,
        );
      }
    }
  }

  return {
    text,
    language,
    detectedLanguage,
    wordCount: countWords(textBeforeReplacements, detectedLanguage ?? language),
    formattingUsed,
    formattingModel,
    formattingDuration,
    formattingActivity,
  };
}

export function accumulateTranscriptionResult(
  results: string[],
  newText: string,
  isCloudProvider: boolean,
): void {
  if (!newText.trim()) {
    return;
  }
  if (isCloudProvider && results.length > 0) {
    results.length = 0;
  }
  results.push(newText);
}

export function sanitizeDetectedLanguage(
  detectedLanguage?: string | null,
): string | undefined {
  const trimmed = detectedLanguage?.trim();
  return trimmed ? trimmed : undefined;
}

export function singleRequestedLanguage(
  languages: string[] | undefined,
): string {
  return languages?.length === 1 ? languages[0] : "auto";
}

export function mergeDetectedLanguage(
  currentLanguage?: string,
  nextLanguage?: string,
): string | undefined {
  return (
    sanitizeDetectedLanguage(nextLanguage) ??
    sanitizeDetectedLanguage(currentLanguage)
  );
}
