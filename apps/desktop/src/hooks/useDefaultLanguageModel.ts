import { useMemo, useCallback, useState } from "react";
import { api } from "@/trpc/react";
import { toast } from "sonner";
import type { FormatterConfig } from "@/types/formatter";
import { useTranslation } from "react-i18next";

import type { ComboboxOption } from "@/components/ui/combobox";
import {
  getLocalLanguageModelSelectionKey,
  getModelSelectionKey,
  getSpeechModelSelectionKey,
  resolveStoredModelSelectionValue,
} from "@/utils/model-selection";
import {
  PROVIDER_TYPES,
  getProviderDisplayName,
} from "@/constants/provider-types";

export interface LanguageModelOption extends ComboboxOption {
  /** Model name without the provider. */
  name: string;
  /** Where the model runs; `label` is the provider name or its translation. */
  runsOn: { kind: "cloud" | "local" | "provider"; label: string };
}

interface UseDefaultLanguageModelReturn {
  // State
  formattingEnabled: boolean;
  defaultModelId: string;
  modelOptions: LanguageModelOption[];
  defaultModel: LanguageModelOption | undefined;
  cloudFallbackModel: LanguageModelOption | undefined;

  // Derived booleans
  /** The settings and models are read: "no model" is not just "not read yet". */
  isLoaded: boolean;
  isCloudSpeechSelected: boolean;
  hasLanguageModels: boolean;
  disableFormattingToggle: boolean;
  hasModelOptions: boolean;
  showCloudRequiresSpeech: boolean;
  showCloudRequiresAuth: boolean;
  showCloudReady: boolean;
  showNoLanguageModels: boolean;
  showNoDefaultModel: boolean;

  // Handlers
  handleFormattingEnabledChange: (enabled: boolean) => void;
  handleDefaultModelChange: (modelId: string) => void;
  handleCloudLogin: () => Promise<void>;

  // Loading state
  isLoginPending: boolean;
}

const NO_MODELS: never[] = [];

export function useDefaultLanguageModel(): UseDefaultLanguageModelReturn {
  const { t } = useTranslation();
  // tRPC queries
  const formatterConfigQuery = api.settings.getFormatterConfig.useQuery();
  const languageModelsQuery = api.models.getModels.useQuery({
    type: "language",
  });
  const localLanguageModelsQuery =
    api.models.getAvailableLanguageModels.useQuery();
  const speechModelQuery = api.models.getSelectedModel.useQuery();
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | undefined>(
    undefined,
  );
  const utils = api.useUtils();

  // Use query data directly
  const formatterConfig = formatterConfigQuery.data ?? null;

  // Mutations with optimistic updates
  const setFormatterConfigMutation =
    api.settings.setFormatterConfig.useMutation({
      onMutate: async (newConfig) => {
        // Cancel outgoing refetches
        await utils.settings.getFormatterConfig.cancel();

        // Snapshot previous value
        const previousConfig = utils.settings.getFormatterConfig.getData();

        // Optimistically update
        utils.settings.getFormatterConfig.setData(undefined, newConfig);

        return { previousConfig };
      },
      onError: (error, _newConfig, context) => {
        // Rollback on error
        if (context?.previousConfig) {
          utils.settings.getFormatterConfig.setData(
            undefined,
            context.previousConfig,
          );
        }
        console.error("Failed to save formatting settings:", error);
        toast.error(t("settings.dictation.formatting.toast.saveFailed"));
      },
      onSettled: () => {
        // Refetch to ensure consistency
        utils.settings.getFormatterConfig.invalidate();
      },
    });

  const loginMutation = api.auth.login.useMutation({
    onSuccess: () => {
      toast.info(t("settings.dictation.formatting.toast.loginInBrowser"));
    },
    onError: (error) => {
      console.error("Failed to initiate login:", error);
      toast.error(t("settings.dictation.formatting.toast.loginStartFailed"));
    },
  });

  // Subscriptions
  api.models.onSelectionChanged.useSubscription(undefined, {
    onData: ({ modelType }) => {
      if (modelType === "speech") {
        utils.settings.getFormatterConfig.invalidate();
        utils.models.getSelectedModel.invalidate();
      } else if (modelType === "language") {
        // Main filled or cleared the default language model or an override.
        utils.settings.getFormatterConfig.invalidate();
        utils.models.getModelOverrides.invalidate();
        utils.models.getModels.invalidate({ type: "language" });
      }
    },
    onError: (error) => {
      console.error("Selection changed subscription error:", error);
    },
  });

  api.auth.onAuthStateChange.useSubscription(undefined, {
    onData: (authState) => {
      setIsAuthenticated(authState.isAuthenticated);
    },
    onError: (error) => {
      console.error("Auth state subscription error:", error);
    },
  });

  // Derived values
  const languageModels = languageModelsQuery.data ?? NO_MODELS;
  const hasLanguageModels = languageModels.length > 0;
  const isCloudSpeechSelected = speechModelQuery.data === "amical-cloud";
  const cloudOptionValue = getSpeechModelSelectionKey("amical-cloud");
  const canUseCloudFormatting =
    isCloudSpeechSelected && (isAuthenticated ?? false);
  const hasModelOptions = hasLanguageModels || canUseCloudFormatting;
  const formattingEnabled = formatterConfig?.enabled ?? false;
  const disableFormattingToggle = !hasModelOptions;

  const modelOptions = useMemo<LanguageModelOption[]>(() => {
    const getCloudDisabledReason = () => {
      if (!isCloudSpeechSelected && !isAuthenticated) {
        return t("settings.dictation.formatting.disabledReason.cloudAndSignIn");
      }
      if (!isCloudSpeechSelected) {
        return t("settings.dictation.formatting.disabledReason.cloud");
      }
      if (!isAuthenticated) {
        return t("settings.dictation.formatting.disabledReason.signIn");
      }
      return undefined;
    };

    const cloudLabel = t("settings.dictation.formatting.cloudOptionLabel");
    const localGroup = t("settings.dictation.formatting.localGroup");
    const providersGroup = t("settings.aiModels.language.tabs.providers");

    const runsOnLocal = { kind: "local", label: localGroup } as const;

    const cloudOption: LanguageModelOption = {
      value: cloudOptionValue,
      label: cloudLabel,
      name: cloudLabel,
      runsOn: { kind: "cloud", label: cloudLabel },
      disabled: !canUseCloudFormatting,
      disabledReason: getCloudDisabledReason(),
      group: cloudLabel,
    };

    const options = languageModels.map((model): LanguageModelOption => {
      const isLocal = model.providerType === PROVIDER_TYPES.localLlama;
      return {
        value: getModelSelectionKey(
          model.providerInstanceId,
          model.type,
          model.id,
        ),
        label: `${model.name} (${model.provider})`,
        name: model.name,
        runsOn: isLocal
          ? runsOnLocal
          : { kind: "provider", label: model.provider },
        group: isLocal ? localGroup : providersGroup,
      };
    });
    const localOptions = options.filter(
      ({ runsOn }) => runsOn.kind === "local",
    );
    const providerOptions = options.filter(
      ({ runsOn }) => runsOn.kind === "provider",
    );

    // Local models that are not downloaded yet: shown, not selectable.
    const localLabel = getProviderDisplayName(PROVIDER_TYPES.localLlama);
    const downloadedValues = new Set(localOptions.map((o) => o.value));
    const notDownloadedLocalOptions = (localLanguageModelsQuery.data ?? [])
      .map((local) => ({
        value: getLocalLanguageModelSelectionKey(local.id),
        label: `${local.name} (${localLabel})`,
        name: local.name,
        runsOn: runsOnLocal,
        disabled: true,
        disabledReason: t(
          "settings.dictation.formatting.disabledReason.notDownloaded",
        ),
        group: localGroup,
      }))
      .filter((option) => !downloadedValues.has(option.value));

    return [
      cloudOption,
      ...localOptions,
      ...notDownloadedLocalOptions,
      ...providerOptions,
    ];
  }, [
    canUseCloudFormatting,
    isCloudSpeechSelected,
    isAuthenticated,
    cloudOptionValue,
    languageModels,
    localLanguageModelsQuery.data,
    t,
  ]);

  const optionValues = useMemo(() => {
    return new Set(modelOptions.map((option) => option.value));
  }, [modelOptions]);

  const defaultModelId = useMemo(() => {
    const preferredModelId = formatterConfig?.modelId || "";

    if (optionValues.has(preferredModelId)) {
      return preferredModelId;
    }

    if (preferredModelId === "amical-cloud") {
      return cloudOptionValue;
    }

    const normalizedSelection = resolveStoredModelSelectionValue(
      languageModels,
      preferredModelId,
      "language",
    );

    return normalizedSelection && optionValues.has(normalizedSelection)
      ? normalizedSelection
      : "";
  }, [
    cloudOptionValue,
    formatterConfig?.modelId,
    languageModels,
    optionValues,
  ]);

  const defaultModel = modelOptions.find(
    (option) => option.value === defaultModelId,
  );

  // The default goes back to this model when the speech model leaves Amical
  // Cloud. Only downloaded or synced language models resolve, so never
  // Amical Cloud.
  const cloudFallbackModel = useMemo(() => {
    const value = resolveStoredModelSelectionValue(
      languageModels,
      formatterConfig?.fallbackModelId,
      "language",
    );
    return modelOptions.find((option) => option.value === value);
  }, [formatterConfig?.fallbackModelId, modelOptions, languageModels]);

  // Inline state conditions
  const showCloudRequiresSpeech =
    defaultModelId === cloudOptionValue && !isCloudSpeechSelected;
  const showCloudRequiresAuth =
    defaultModelId === cloudOptionValue &&
    isCloudSpeechSelected &&
    !isAuthenticated;
  const showCloudReady =
    defaultModelId === cloudOptionValue && canUseCloudFormatting;
  const showNoLanguageModels =
    !hasLanguageModels &&
    !canUseCloudFormatting &&
    defaultModelId !== cloudOptionValue;
  const showNoDefaultModel = !defaultModelId && hasModelOptions;

  // Handlers
  const handleFormattingEnabledChange = useCallback(
    (enabled: boolean) => {
      const nextConfig: FormatterConfig = {
        enabled,
        modelId: formatterConfig?.modelId,
        fallbackModelId: formatterConfig?.fallbackModelId,
      };
      setFormatterConfigMutation.mutate(nextConfig);
    },
    [formatterConfig, setFormatterConfigMutation],
  );

  const handleDefaultModelChange = useCallback(
    (modelId: string) => {
      if (!modelId) {
        return;
      }

      const currentModelId = formatterConfig?.modelId || "";

      if (modelId === currentModelId) {
        return;
      }

      const nextConfig: FormatterConfig = {
        enabled: formatterConfig?.enabled ?? false,
        modelId,
        fallbackModelId: formatterConfig?.fallbackModelId,
      };

      if (modelId !== cloudOptionValue) {
        nextConfig.fallbackModelId = modelId;
      } else if (
        !nextConfig.fallbackModelId &&
        currentModelId &&
        currentModelId !== cloudOptionValue
      ) {
        nextConfig.fallbackModelId = currentModelId;
      }

      setFormatterConfigMutation.mutate(nextConfig);
    },
    [formatterConfig, cloudOptionValue, setFormatterConfigMutation],
  );

  const handleCloudLogin = useCallback(async () => {
    try {
      await loginMutation.mutateAsync();
    } catch {
      // Errors already handled in mutation callbacks
    }
  }, [loginMutation]);

  return {
    // State
    formattingEnabled,
    defaultModelId,
    modelOptions,
    defaultModel,
    cloudFallbackModel,

    // Derived booleans
    isLoaded:
      formatterConfigQuery.isSuccess &&
      languageModelsQuery.isSuccess &&
      speechModelQuery.isSuccess,
    isCloudSpeechSelected,
    hasLanguageModels,
    disableFormattingToggle,
    hasModelOptions,
    showCloudRequiresSpeech,
    showCloudRequiresAuth,
    showCloudReady,
    showNoLanguageModels,
    showNoDefaultModel,

    // Handlers
    handleFormattingEnabledChange,
    handleDefaultModelChange,
    handleCloudLogin,

    // Loading state
    isLoginPending: loginMutation.isPending,
  };
}
