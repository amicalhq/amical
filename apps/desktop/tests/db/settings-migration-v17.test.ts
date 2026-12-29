import { describe, expect, it } from "vite-plus/test";
import {
  CURRENT_SETTINGS_VERSION,
  migrateSettings,
} from "../../src/db/settings-migrations";
import { migrateToV17 } from "../../src/db/settings-migrations/v17";

const MODEL = "system-openrouter::language::test/model";
const CLOUD = "system-amical::speech::amical-cloud";

describe("migrateToV17", () => {
  it("makes the default the formatting model when none is saved", () => {
    const migrated = migrateToV17({
      formatterConfig: { enabled: true },
      modelProvidersConfig: {
        defaultSpeechModel: "",
        defaultLanguageModel: MODEL,
      },
    });

    expect(migrated.formatterConfig).toEqual({
      enabled: true,
      modelId: MODEL,
      fallbackModelId: MODEL,
    });
    expect(migrated.modelProvidersConfig).toEqual({ defaultSpeechModel: "" });
  });

  it("keeps a saved formatting model", () => {
    const formatterConfig = {
      enabled: true,
      modelId: "system-ollama::language::other",
      fallbackModelId: "system-ollama::language::other",
    };

    expect(
      migrateToV17({
        formatterConfig,
        modelProvidersConfig: { defaultLanguageModel: MODEL },
      }).formatterConfig,
    ).toEqual(formatterConfig);
  });

  it("fills an empty Amical Cloud fallback with the default", () => {
    expect(
      migrateToV17({
        formatterConfig: { enabled: true, modelId: CLOUD },
        modelProvidersConfig: { defaultLanguageModel: MODEL },
      }).formatterConfig,
    ).toEqual({ enabled: true, modelId: CLOUD, fallbackModelId: MODEL });
  });

  it("drops an empty default and changes nothing else", () => {
    expect(
      migrateToV17({
        modelProvidersConfig: {
          defaultSpeechModel: "",
          defaultLanguageModel: "",
          defaultEmbeddingModel: "",
        },
      }),
    ).toEqual({
      modelProvidersConfig: {
        defaultSpeechModel: "",
        defaultEmbeddingModel: "",
      },
    });
  });

  it("is registered as the current migration", () => {
    expect(CURRENT_SETTINGS_VERSION).toBe(17);
    expect(
      migrateSettings(
        { modelProvidersConfig: { defaultLanguageModel: MODEL } },
        16,
      ).formatterConfig,
    ).toEqual({ enabled: false, modelId: MODEL, fallbackModelId: MODEL });
  });
});
