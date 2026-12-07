import type { AppSettingsData } from "../schema";
import { isAmicalCloudSelectionValue } from "../../utils/model-selection";

type AppSettingsDataBeforeV17 = AppSettingsData & {
  modelProvidersConfig?: AppSettingsData["modelProvidersConfig"] & {
    defaultLanguageModel?: string;
  };
};

// v16 -> v17: one formatting model. Before v17, formatting used
// formatterConfig.modelId and, when that was empty, the separate
// modelProvidersConfig.defaultLanguageModel; Amical Cloud formatting also
// fell back to it. The default moves into the formatter config where it
// was the fallback, and the field is removed.
export function migrateToV17(data: unknown): AppSettingsData {
  const oldData = data as AppSettingsDataBeforeV17;
  const providers = oldData.modelProvidersConfig;
  if (!providers || !("defaultLanguageModel" in providers)) {
    return oldData;
  }

  const { defaultLanguageModel, ...otherProviders } = providers;
  const formatter = oldData.formatterConfig;
  let formatterConfig = formatter;
  if (defaultLanguageModel && !formatter?.modelId) {
    formatterConfig = {
      enabled: false,
      ...formatter,
      modelId: defaultLanguageModel,
      fallbackModelId: defaultLanguageModel,
    };
  } else if (
    defaultLanguageModel &&
    formatter &&
    isAmicalCloudSelectionValue(formatter.modelId) &&
    !formatter.fallbackModelId
  ) {
    formatterConfig = { ...formatter, fallbackModelId: defaultLanguageModel };
  }

  return { ...oldData, modelProvidersConfig: otherProviders, formatterConfig };
}
