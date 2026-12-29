import { describe, expect, it, vi } from "vite-plus/test";
import { PROVIDER_TYPES } from "../../src/constants/provider-types";
import type { ModelService } from "../../src/services/model-service";
import type { SettingsService } from "../../src/services/settings-service";
import {
  accumulateTranscriptionResult,
  canWriteDraft,
  findLocalFormattingModel,
  findLocalLanguageModelInUse,
  formattingProviderFactory,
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

const localModel = createFormatterModel({
  id: "gemma-4-e2b",
  providerType: PROVIDER_TYPES.localLlama,
  providerInstanceId: "system-local-llama",
  provider: "Local",
  localPath: "/models/gemma-4-E2B-it-Q4_0.gguf",
});
const localKey = "system-local-llama::language::gemma-4-e2b";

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
  formatterConfig?: {
    enabled: boolean;
    modelId?: string;
    fallbackModelId?: string;
  } | null;
  modelOverrides?: { draft?: string };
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
    getModelOverrides: vi.fn(async () => options?.modelOverrides ?? {}),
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
    createFormattingProvider:
      options?.createFormattingProvider ?? vi.fn(async () => null),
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

  it("fits a local transcript to the sentence before it, in its language", async () => {
    const fit = async (text: string, before: string, languages: string[]) =>
      (
        await prepareTranscriptText(
          {
            text,
            usedCloudProvider: false,
            context: createContext({
              languages,
              accessibilityContext: {
                context: { textSelection: { preSelectionText: before } },
              } as DictationContext["accessibilityContext"],
            }),
          },
          createDependencies(),
        )
      ).text;

    expect(await fit("We should ship it.", "I think that", ["en"])).toBe(
      " we should ship it. ",
    );
    // German nouns keep their capital.
    expect(await fit("Bericht gelesen.", "Ich habe den", ["de"])).toBe(
      " Bericht gelesen. ",
    );
  });

  it("fits the text to the cursor before it inserts the replacements", async () => {
    const insert = async (snippet: string) =>
      (
        await prepareTranscriptText(
          {
            text: "sig",
            usedCloudProvider: false,
            context: createContext({
              replacements: new Map([["sig", snippet]]),
              accessibilityContext: {
                context: {
                  textSelection: { preSelectionText: "Thanks for the update," },
                },
              } as DictationContext["accessibilityContext"],
            }),
          },
          createDependencies(),
        )
      ).text;

    // The snippet keeps its capital and its final stop.
    expect(await insert("Best, Alex.")).toBe(" Best, Alex. ");
    // The edge spacing is set for the snippet, not for the trigger word.
    expect(await insert("Best,\nAlex\n")).toBe(" Best,\nAlex ");
    expect(await insert("よろしくお願いします。")).toBe(
      "よろしくお願いします。",
    );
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

    expect(format).toHaveBeenCalledWith({
      text: "raw",
      prompt: expect.objectContaining({ kind: "format" }),
    });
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

    const result = await prepareTranscriptText(
      {
        text: "formatted locally",
        usedCloudProvider: false,
        context: createContext(),
      },
      createDependencies({
        formatterConfig: { enabled: true, modelId: localKey },
        models: [localModel],
        createFormattingProvider: formattingProviderFactory({ formatter }),
      }),
    );

    expect(formatter).toHaveBeenCalledWith({
      path: "/models/gemma-4-E2B-it-Q4_0.gguf",
      chatFormat: "gemma4",
    });
    expect(result.text).toBe("Formatted locally. ");
    expect(result.formattingModel).toBe(localKey);
    expect(result.formattingActivity).toEqual({
      provider: "llama-cpp",
      model: "gemma-4-e2b",
      execution: "local",
    });
  });
});

describe("Draft without Amical Cloud", () => {
  const selection = {
    context: {
      textSelection: {
        selectedText: "Can you attend at 3 PM?",
        preSelectionText: null,
        postSelectionText: null,
      },
    },
  } as unknown as DictationContext["accessibilityContext"];

  it("writes the Draft with the language model, also with formatting off", async () => {
    const format = vi.fn(async () => "Yes, I can make it.");
    const result = await prepareTranscriptText(
      {
        text: "reply that i can make it",
        usedCloudProvider: false,
        context: createContext({
          isInstruct: true,
          accessibilityContext: selection,
        }),
      },
      createDependencies({
        formatterConfig: { enabled: false, modelId: "formatter-model" },
        models: [createFormatterModel()],
        createFormattingProvider: vi.fn(async () => ({ name: "fake", format })),
      }),
    );

    expect(format).toHaveBeenCalledWith({
      text: "reply that i can make it",
      prompt: expect.objectContaining({
        kind: "instruct",
        systemPrompt: expect.stringContaining(
          "<selected_text>Can you attend at 3 PM?</selected_text>",
        ),
      }),
    });
    expect(result.text).toBe("Yes, I can make it. ");
    expect(result.formattingUsed).toBe(true);
  });

  it("uses the last other formatting model when formatting uses Amical Cloud", async () => {
    const format = vi.fn(async () => "Draft.");
    const createFormattingProvider = vi.fn(async () => ({
      name: "fake",
      format,
    }));
    await prepareTranscriptText(
      {
        text: "write a draft",
        usedCloudProvider: false,
        context: createContext({ isInstruct: true }),
      },
      createDependencies({
        formatterConfig: {
          enabled: true,
          modelId: getSpeechModelSelectionKey("amical-cloud"),
          fallbackModelId: "formatter-model",
        },
        models: [createFormatterModel()],
        createFormattingProvider,
      }),
    );

    expect(createFormattingProvider).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "formatter-model" }),
    );
    expect(format).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.objectContaining({ kind: "instruct" }),
      }),
    );
  });

  it("finds a language model only when its formatter can be made", async () => {
    const local = formattingProviderFactory({
      formatter: () => ({ name: "local-llama", format: vi.fn() }),
    });
    const remote = vi.fn(async () => ({ name: "remote", format: vi.fn() }));
    const unconfigured = vi.fn(async () => null);
    const cloudFormatter = getSpeechModelSelectionKey("amical-cloud");
    const cases: [Parameters<typeof createDependencies>[0], boolean][] = [
      // Formatting off: the selected model still writes Drafts.
      [
        {
          formatterConfig: { enabled: false, modelId: localKey },
          models: [localModel],
          createFormattingProvider: local,
        },
        true,
      ],
      // A local model that is not downloaded.
      [
        {
          formatterConfig: { enabled: true, modelId: localKey },
          models: [{ ...localModel, localPath: null }],
          createFormattingProvider: local,
        },
        false,
      ],
      [
        {
          formatterConfig: { enabled: true, modelId: "formatter-model" },
          models: [createFormatterModel()],
          createFormattingProvider: remote,
        },
        true,
      ],
      // A provider without its key or URL.
      [
        {
          formatterConfig: { enabled: true, modelId: "formatter-model" },
          models: [createFormatterModel()],
          createFormattingProvider: unconfigured,
        },
        false,
      ],
      [
        {
          formatterConfig: null,
          models: [createFormatterModel()],
          createFormattingProvider: remote,
        },
        false,
      ],
      // Formatting on Amical Cloud: the last other formatting model.
      [
        {
          formatterConfig: {
            enabled: true,
            modelId: cloudFormatter,
            fallbackModelId: "formatter-model",
          },
          models: [createFormatterModel()],
          createFormattingProvider: remote,
        },
        true,
      ],
    ];
    for (const [options, expected] of cases) {
      await expect(
        canWriteDraft(createDependencies(options), false),
      ).resolves.toBe(expected);
    }
  });

  it("fails when the language model fails, instead of returning the instruction", async () => {
    const draft = (
      createFormattingProvider: PrepareTranscriptTextDependencies["createFormattingProvider"],
      models = [createFormatterModel()],
    ) =>
      prepareTranscriptText(
        {
          text: "write a draft",
          usedCloudProvider: false,
          context: createContext({ isInstruct: true }),
        },
        createDependencies({
          formatterConfig: { enabled: true, modelId: "formatter-model" },
          models,
          createFormattingProvider,
        }),
      );
    const format = vi.fn(async () => {
      throw new Error("model unavailable");
    });

    await expect(draft(async () => ({ name: "fake", format }))).rejects.toThrow(
      "model unavailable",
    );
    await expect(draft(async () => null)).rejects.toThrow();
    await expect(draft(async () => null, [])).rejects.toThrow();
  });
});

describe("Draft with its own model", () => {
  const draftModel = createFormatterModel({ id: "draft-model" });
  const draftKey = "system-openrouter::language::draft-model";
  const continuesSentence = {
    context: { textSelection: { preSelectionText: "I think that" } },
  } as DictationContext["accessibilityContext"];

  it.each([false, true])(
    "writes the Draft with that model and fits it to the cursor (cloud speech: %s)",
    async (usedCloudProvider) => {
      const createFormattingProvider = vi.fn(async () => ({
        name: "fake",
        format: vi.fn(async () => "We should ship it."),
      }));
      const result = await prepareTranscriptText(
        {
          text: "say that we should ship",
          usedCloudProvider,
          context: createContext({
            isInstruct: true,
            draftModelId: draftKey,
            accessibilityContext: continuesSentence,
          }),
        },
        createDependencies({
          formatterConfig: {
            enabled: true,
            modelId: usedCloudProvider ? "amical-cloud" : "formatter-model",
          },
          models: [createFormatterModel(), draftModel],
          createFormattingProvider,
        }),
      );

      expect(createFormattingProvider).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        expect.objectContaining({ id: "draft-model" }),
      );
      expect(result).toMatchObject({
        text: " we should ship it. ",
        formattingModel: draftKey,
      });
    },
  );

  it("does not format a Draft that Amical Cloud wrote", async () => {
    const createFormattingProvider = vi.fn();
    const result = await prepareTranscriptText(
      {
        text: "Finished Draft.",
        usedCloudProvider: true,
        context: createContext({ isInstruct: true }),
      },
      createDependencies({
        formatterConfig: { enabled: true, modelId: "formatter-model" },
        models: [createFormatterModel()],
        createFormattingProvider,
      }),
    );

    expect(createFormattingProvider).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      text: "Finished Draft.",
      formattingModel: getSpeechModelSelectionKey("amical-cloud"),
    });
  });

  it("formats dictation with the default model, not with the Draft model", async () => {
    const createFormattingProvider = vi.fn(async () => ({
      name: "fake",
      format: vi.fn(async () => "Formatted."),
    }));
    await prepareTranscriptText(
      {
        text: "formatted",
        usedCloudProvider: false,
        context: createContext({ draftModelId: draftKey }),
      },
      createDependencies({
        formatterConfig: { enabled: true, modelId: "formatter-model" },
        models: [createFormatterModel(), draftModel],
        createFormattingProvider,
      }),
    );

    expect(createFormattingProvider).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ id: "formatter-model" }),
    );
  });

  it("needs a model that can run, also with Amical Cloud speech", async () => {
    const can = (modelOverrides: { draft?: string }, makes: boolean) =>
      canWriteDraft(
        createDependencies({
          modelOverrides,
          models: [draftModel],
          createFormattingProvider: async () =>
            makes ? { name: "fake", format: vi.fn() } : null,
        }),
        true,
      );

    await expect(can({}, false)).resolves.toBe(true);
    await expect(can({ draft: draftKey }, true)).resolves.toBe(true);
    await expect(can({ draft: draftKey }, false)).resolves.toBe(false);
  });
});

it("fits text that a language model formatted to the cursor, also with Amical Cloud speech", async () => {
  const run = async (format: () => Promise<string>) =>
    (
      await prepareTranscriptText(
        {
          text: " we should ship it. ",
          usedCloudProvider: true,
          context: createContext({
            accessibilityContext: {
              context: { textSelection: { preSelectionText: "I think that" } },
            } as DictationContext["accessibilityContext"],
          }),
        },
        createDependencies({
          formatterConfig: { enabled: true, modelId: "formatter-model" },
          models: [createFormatterModel()],
          createFormattingProvider: async () => ({ name: "fake", format }),
        }),
      )
    ).text;

  await expect(run(async () => "We should ship it.")).resolves.toBe(
    " we should ship it. ",
  );
  // A failed formatter keeps the text that Amical Cloud fitted.
  await expect(
    run(async () => {
      throw new Error("unavailable");
    }),
  ).resolves.toBe(" we should ship it. ");
});

describe("findLocalFormattingModel", () => {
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

describe("findLocalLanguageModelInUse", () => {
  const find = (
    options: Parameters<typeof createDependencies>[0],
    usesCloudSpeech: boolean,
  ) =>
    findLocalLanguageModelInUse(
      createDependencies({ models: [localModel], ...options }),
      usesCloudSpeech,
    );
  const cloudDefault = {
    enabled: true,
    modelId: getSpeechModelSelectionKey("amical-cloud"),
    fallbackModelId: localKey,
  };

  it("includes the model that writes the Draft", async () => {
    const formattingOff = { enabled: false, modelId: localKey };
    await expect(
      find({ formatterConfig: formattingOff }, false),
    ).resolves.not.toBeNull();
    await expect(
      find(
        {
          formatterConfig: cloudDefault,
          modelOverrides: { draft: localKey },
        },
        true,
      ),
    ).resolves.not.toBeNull();
  });

  it("finds nothing when Amical Cloud writes the Draft and formats", async () => {
    await expect(
      find({ formatterConfig: cloudDefault }, true),
    ).resolves.toBeNull();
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
