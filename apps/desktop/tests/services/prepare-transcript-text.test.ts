import { describe, expect, it, vi } from "vitest";
import { PROVIDER_TYPES } from "../../src/constants/provider-types";
import type { ModelService } from "../../src/services/model-service";
import type { SettingsService } from "../../src/services/settings-service";
import {
  accumulateTranscriptionResult,
  findLocalFormattingModel,
  mergeDetectedLanguage,
  prepareTranscriptText,
  type PrepareTranscriptTextDependencies,
  singleRequestedLanguage,
} from "../../src/services/transcription/prepare-transcript-text";
import type { DictationContext } from "../../src/services/transcription/types";
import { getSpeechModelSelectionKey } from "../../src/utils/model-selection";

type SyncedModel = Awaited<
  ReturnType<
    Pick<ModelService, "getSyncedProviderModels">["getSyncedProviderModels"]
  >
>[number];

function createFormatterModel(
  overrides: Partial<SyncedModel> = {},
): SyncedModel {
  return {
    id: "formatter-model",
    providerType: PROVIDER_TYPES.openRouter,
    providerInstanceId: "system-openrouter",
    provider: "OpenRouter",
    name: "Formatter",
    type: "language",
    size: null,
    context: null,
    description: null,
    localPath: null,
    sizeBytes: null,
    checksum: null,
    downloadedAt: null,
    originalModel: null,
    speed: null,
    accuracy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function createContext(
  overrides: Partial<DictationContext> = {},
): DictationContext {
  return {
    sessionId: "session-1",
    vocabulary: [],
    replacements: new Map(),
    languages: ["en"],
    formattingStyle: "formal",
    audio: { source: "microphone" },
    accessibilityContext: null,
    cloudFormattingEnabled: false,
    isInstruct: false,
    ...overrides,
  };
}

function createDependencies(options?: {
  formatterConfig?: { enabled: boolean; modelId?: string } | null;
  models?: Awaited<
    ReturnType<
      Pick<ModelService, "getSyncedProviderModels">["getSyncedProviderModels"]
    >
  >;
  createFormattingProvider?: PrepareTranscriptTextDependencies["createFormattingProvider"];
  openAICompatibleBaseURL?: string;
  ollamaURL?: string;
}): PrepareTranscriptTextDependencies {
  const settingsService = {
    getFormatterConfig: vi.fn(
      async () => options?.formatterConfig ?? { enabled: false },
    ),
    getDefaultLanguageModel: vi.fn(async () => undefined),
    getOpenAICompatibleConfig: vi.fn(async () =>
      options?.openAICompatibleBaseURL
        ? { apiKey: "test-key", baseURL: options.openAICompatibleBaseURL }
        : undefined,
    ),
    getOllamaConfig: vi.fn(async () =>
      options?.ollamaURL ? { url: options.ollamaURL } : undefined,
    ),
  } as unknown as SettingsService;
  const modelService = {
    getSyncedProviderModels: vi.fn(async () => options?.models ?? []),
  };

  return {
    settingsService,
    modelService,
    createFormattingProvider: options?.createFormattingProvider,
  };
}

describe("prepareTranscriptText", () => {
  it("applies replacements after formatting policy and counts the pre-replacement text", async () => {
    const result = await prepareTranscriptText(
      {
        text: "hello",
        usedCloudProvider: false,
        context: createContext({
          replacements: new Map([["hello", "hello world"]]),
        }),
        detectedLanguage: " en ",
      },
      createDependencies(),
    );

    expect(result).toMatchObject({
      text: "hello world ",
      language: "en",
      detectedLanguage: "en",
      wordCount: 1,
      formattingUsed: false,
    });
  });

  it("normalizes local boundaries using the insertion context", async () => {
    const result = await prepareTranscriptText(
      {
        text: "hello",
        usedCloudProvider: false,
        context: createContext({
          accessibilityContext: {
            context: {
              textSelection: {
                preSelectionText: "Before ",
                postSelectionText: " after",
              },
            },
          } as DictationContext["accessibilityContext"],
        }),
      },
      createDependencies(),
    );

    expect(result.text).toBe("hello");
  });

  it("recognizes formatting already performed by Amical Cloud and skips local boundary changes", async () => {
    const createFormattingProvider = vi.fn();
    const result = await prepareTranscriptText(
      {
        text: "cloud result",
        usedCloudProvider: true,
        context: createContext(),
      },
      createDependencies({
        formatterConfig: { enabled: true, modelId: "amical-cloud" },
        createFormattingProvider,
      }),
    );

    expect(result).toMatchObject({
      text: "cloud result",
      formattingUsed: true,
      formattingModel: getSpeechModelSelectionKey("amical-cloud"),
      formattingActivity: {
        provider: "amical",
        model: "amical-cloud",
        execution: "amical_cloud",
      },
    });
    expect(createFormattingProvider).not.toHaveBeenCalled();
  });

  it("does not apply Amical Cloud formatting to a local transcription", async () => {
    const createFormattingProvider = vi.fn();
    const result = await prepareTranscriptText(
      {
        text: "local result",
        usedCloudProvider: false,
        context: createContext(),
      },
      createDependencies({
        formatterConfig: { enabled: true, modelId: "amical-cloud" },
        createFormattingProvider,
      }),
    );

    expect(result).toMatchObject({
      text: "local result ",
      formattingUsed: false,
    });
    expect(createFormattingProvider).not.toHaveBeenCalled();
  });

  it("runs a selected remote formatter before replacements", async () => {
    const format = vi.fn(async () => "formatted shortcut");
    const createFormattingProvider = vi.fn(async () => ({
      name: "fake-formatter",
      format,
    })) as PrepareTranscriptTextDependencies["createFormattingProvider"];
    const result = await prepareTranscriptText(
      {
        text: "raw",
        usedCloudProvider: false,
        context: createContext({
          replacements: new Map([["shortcut", "expanded text"]]),
        }),
      },
      createDependencies({
        formatterConfig: { enabled: true, modelId: "formatter-model" },
        models: [createFormatterModel()],
        createFormattingProvider,
      }),
    );

    expect(format).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "raw",
        context: expect.objectContaining({
          aggregatedTranscription: "raw",
        }),
      }),
    );
    expect(result.text).toBe("formatted expanded text ");
    expect(result.wordCount).toBe(2);
    expect(result.formattingUsed).toBe(true);
    expect(result.formattingModel).toBe(
      "system-openrouter::language::formatter-model",
    );
    expect(result.formattingActivity).toEqual({
      provider: "openrouter",
      model: "formatter-model",
      execution: "provider_cloud",
    });
  });

  it("uses unformatted text when a remote formatter fails", async () => {
    const createFormattingProvider = vi.fn(async () => ({
      name: "fake-formatter",
      format: vi.fn(async () => {
        throw new Error("formatter unavailable");
      }),
    })) as PrepareTranscriptTextDependencies["createFormattingProvider"];

    const result = await prepareTranscriptText(
      {
        text: "raw text",
        usedCloudProvider: false,
        context: createContext(),
      },
      createDependencies({
        formatterConfig: { enabled: true, modelId: "formatter-model" },
        models: [createFormatterModel()],
        createFormattingProvider,
      }),
    );

    expect(result).toMatchObject({
      text: "raw text ",
      formattingUsed: false,
    });
  });

  it("reports a localhost OpenAI-compatible formatter as local execution", async () => {
    const createFormattingProvider = vi.fn(async () => ({
      name: "openai-compatible",
      format: vi.fn(async () => "formatted locally"),
    })) as PrepareTranscriptTextDependencies["createFormattingProvider"];

    const result = await prepareTranscriptText(
      {
        text: "raw text",
        usedCloudProvider: false,
        context: createContext(),
      },
      createDependencies({
        formatterConfig: { enabled: true, modelId: "formatter-model" },
        models: [
          createFormatterModel({
            providerType: PROVIDER_TYPES.openAICompatible,
            providerInstanceId: "system-openai-compatible",
            provider: "OpenAI Compatible",
          }),
        ],
        openAICompatibleBaseURL: "http://localhost:1234/v1",
        createFormattingProvider,
      }),
    );

    expect(result.formattingActivity).toEqual({
      provider: "openai-compatible",
      model: "formatter-model",
      execution: "local",
    });
  });

  it("reports a remote Ollama formatter as provider-cloud execution", async () => {
    const createFormattingProvider = vi.fn(async () => ({
      name: "ollama",
      format: vi.fn(async () => "formatted remotely"),
    })) as PrepareTranscriptTextDependencies["createFormattingProvider"];

    const result = await prepareTranscriptText(
      {
        text: "raw text",
        usedCloudProvider: false,
        context: createContext(),
      },
      createDependencies({
        formatterConfig: { enabled: true, modelId: "formatter-model" },
        models: [
          createFormatterModel({
            providerType: PROVIDER_TYPES.ollama,
            providerInstanceId: "system-ollama",
            provider: "Ollama",
          }),
        ],
        ollamaURL: "https://ollama.example.com",
        createFormattingProvider,
      }),
    );

    expect(result.formattingActivity).toEqual({
      provider: "ollama",
      model: "formatter-model",
      execution: "provider_cloud",
    });
  });

  it("formats with a downloaded local language model on this computer", async () => {
    const format = vi.fn(async () => "Formatted locally.");
    const formatter = vi.fn(() => ({ name: "local-llama", format }));
    const createFormattingProvider = vi.fn();
    const modelId = "system-local-llama::language::gemma-4-e2b";

    const result = await prepareTranscriptText(
      {
        text: "formatted locally",
        usedCloudProvider: false,
        context: createContext(),
      },
      {
        ...createDependencies({
          formatterConfig: { enabled: true, modelId },
          models: [
            createFormatterModel({
              id: "gemma-4-e2b",
              providerType: PROVIDER_TYPES.localLlama,
              providerInstanceId: "system-local-llama",
              provider: "Local",
              localPath: "/models/gemma-4-E2B-it-Q4_0.gguf",
            }),
          ],
          createFormattingProvider:
            createFormattingProvider as PrepareTranscriptTextDependencies["createFormattingProvider"],
        }),
        localLlama: { formatter },
      },
    );

    expect(formatter).toHaveBeenCalledWith({
      path: "/models/gemma-4-E2B-it-Q4_0.gguf",
      chatFormat: "gemma4",
    });
    expect(createFormattingProvider).not.toHaveBeenCalled();
    expect(result.text).toBe("Formatted locally. ");
    expect(result.formattingModel).toBe(modelId);
    expect(result.formattingActivity).toEqual({
      provider: "llama-cpp",
      model: "gemma-4-e2b",
      execution: "local",
    });
  });
});

describe("findLocalFormattingModel", () => {
  const localModel = createFormatterModel({
    id: "gemma-4-e2b",
    providerType: PROVIDER_TYPES.localLlama,
    providerInstanceId: "system-local-llama",
    provider: "Local",
    localPath: "/models/gemma-4-E2B-it-Q4_0.gguf",
  });
  const localKey = "system-local-llama::language::gemma-4-e2b";

  it("finds the downloaded local model that formatting will use", async () => {
    await expect(
      findLocalFormattingModel(
        createDependencies({
          formatterConfig: { enabled: true, modelId: localKey },
          models: [localModel],
        }),
      ),
    ).resolves.toEqual({
      path: "/models/gemma-4-E2B-it-Q4_0.gguf",
      chatFormat: "gemma4",
    });
  });

  it("finds nothing when formatting is off or uses another model", async () => {
    for (const formatterConfig of [
      { enabled: false, modelId: localKey },
      { enabled: true, modelId: getSpeechModelSelectionKey("amical-cloud") },
      { enabled: true, modelId: "formatter-model" },
    ]) {
      await expect(
        findLocalFormattingModel(
          createDependencies({
            formatterConfig,
            models: [localModel, createFormatterModel()],
          }),
        ),
      ).resolves.toBeNull();
    }
  });
});

describe("transcription result helpers", () => {
  it("appends local deltas and replaces cumulative cloud results", () => {
    const localResults = ["first"];
    accumulateTranscriptionResult(localResults, " second", false);
    expect(localResults).toEqual(["first", " second"]);

    const cloudResults = ["first"];
    accumulateTranscriptionResult(cloudResults, "first second", true);
    expect(cloudResults).toEqual(["first second"]);
  });

  it("normalizes requested and detected languages", () => {
    expect(singleRequestedLanguage(undefined)).toBe("auto");
    expect(singleRequestedLanguage(["en", "es"])).toBe("auto");
    expect(singleRequestedLanguage(["ja"])).toBe("ja");
    expect(mergeDetectedLanguage(" en ", " ")).toBe("en");
    expect(mergeDetectedLanguage("en", " ja ")).toBe("ja");
  });
});
