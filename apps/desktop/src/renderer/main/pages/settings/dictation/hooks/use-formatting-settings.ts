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

interface UseFormattingSettingsReturn {
  // State
  formattingEnabled: boolean;
  selectedModelId: string;
  formattingOptions: ComboboxOption[];
  selectedModelLabel: string | undefined;
  cloudFallbackLabel: string | undefined;

  // Derived booleans
  disableFormattingToggle: boolean;
  hasFormattingOptions: boolean;
  showCloudRequiresSpeech: boolean;
  showCloudRequiresAuth: boolean;
  showCloudReady: boolean;
  showNoLanguageModels: boolean;
  showNoFormattingModel: boolean;

  // Handlers
  handleFormattingEnabledChange: (enabled: boolean) => void;
  handleFormattingModelChange: (modelId: string) => void;
  handleCloudLogin: () => Promise<void>;

  // Loading state
  isLoginPending: boolean;
}

export function useFormattingSettings(): UseFormattingSettingsReturn {
  const { t } = useTranslation();
  // tRPC queries
  const formatterConfigQuery = api.settings.getFormatterConfig.useQuery();
  const languageModelsQuery = api.models.getModels.useQuery({
    type: "language",
  });
  const localLanguageModelsQuery =
    api.models.getAvailableLanguageModels.useQuery();
  const speechModelQuery = api.models.getDefaultModel.useQuery({
    type: "speech",
  });
  const defaultLanguageModelQuery = api.models.getDefaultModel.useQuery({
    type: "language",
  });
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
        utils.models.getDefaultModel.invalidate({ type: "speech" });
      } else if (modelType === "language") {
        // Main filled or cleared the formatting model.
        utils.settings.getFormatterConfig.invalidate();
        utils.models.getModels.invalidate({ type: "language" });
        utils.models.getDefaultModel.invalidate({ type: "language" });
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
  const languageModels = languageModelsQuery.data || [];
  const hasLanguageModels = languageModels.length > 0;
  const isCloudSpeechSelected = speechModelQuery.data === "amical-cloud";
  const cloudFormattingOptionValue = getSpeechModelSelectionKey("amical-cloud");
  const canUseCloudFormatting =
    isCloudSpeechSelected && (isAuthenticated ?? false);
  const hasFormattingOptions = hasLanguageModels || canUseCloudFormatting;
  const formattingEnabled = formatterConfig?.enabled ?? false;
  const disableFormattingToggle = !hasFormattingOptions;

  const formattingOptions = useMemo<ComboboxOption[]>(() => {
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

    const cloudOption: ComboboxOption = {
      value: cloudFormattingOptionValue,
      label: cloudLabel,
      disabled: !canUseCloudFormatting,
      disabledReason: getCloudDisabledReason(),
      group: cloudLabel,
    };

    const toOption = (
      model: (typeof languageModels)[number],
      group: string,
    ) => ({
      value: getModelSelectionKey(
        model.providerInstanceId,
        model.type,
        model.id,
      ),
      label: `${model.name} (${model.provider})`,
      group,
    });
    const isLocal = (model: (typeof languageModels)[number]) =>
      model.providerType === PROVIDER_TYPES.localLlama;
    const localOptions = languageModels
      .filter(isLocal)
      .map((model) => toOption(model, localGroup));
    const providerOptions = languageModels
      .filter((model) => !isLocal(model))
      .map((model) => toOption(model, providersGroup));

    // Local models that are not downloaded yet: shown, not selectable.
    const localLabel = getProviderDisplayName(PROVIDER_TYPES.localLlama);
    const downloadedValues = new Set(localOptions.map((o) => o.value));
    const notDownloadedLocalOptions = (localLanguageModelsQuery.data ?? [])
      .map((local) => ({
        value: getLocalLanguageModelSelectionKey(local.id),
        label: `${local.name} (${localLabel})`,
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
    cloudFormattingOptionValue,
    languageModels,
    localLanguageModelsQuery.data,
    t,
  ]);

  const optionValues = useMemo(() => {
    return new Set(formattingOptions.map((option) => option.value));
  }, [formattingOptions]);

  const selectedModelId = useMemo(() => {
    const preferredModelId =
      formatterConfig?.modelId || defaultLanguageModelQuery.data || "";

    if (optionValues.has(preferredModelId)) {
      return preferredModelId;
    }

    if (preferredModelId === "amical-cloud") {
      return cloudFormattingOptionValue;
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
    cloudFormattingOptionValue,
    defaultLanguageModelQuery.data,
    formatterConfig?.modelId,
    languageModels,
    optionValues,
  ]);

  const selectedModelLabel = formattingOptions.find(
    (option) => option.value === selectedModelId,
  )?.label;

  // The model formatting goes back to when the speech model leaves Amical
  // Cloud (same order as the main process: last other model, else default).
  // Only downloaded or synced language models resolve, so never Amical Cloud.
  const cloudFallbackLabel = useMemo(() => {
    const value = resolveStoredModelSelectionValue(
      languageModels,
      formatterConfig?.fallbackModelId || defaultLanguageModelQuery.data,
      "language",
    );
    return formattingOptions.find((option) => option.value === value)?.label;
  }, [
    defaultLanguageModelQuery.data,
    formatterConfig?.fallbackModelId,
    formattingOptions,
    languageModels,
  ]);

  // Inline state conditions
  const showCloudRequiresSpeech =
    selectedModelId === cloudFormattingOptionValue && !isCloudSpeechSelected;
  const showCloudRequiresAuth =
    selectedModelId === cloudFormattingOptionValue &&
    isCloudSpeechSelected &&
    !isAuthenticated;
  const showCloudReady =
    selectedModelId === cloudFormattingOptionValue && canUseCloudFormatting;
  const showNoLanguageModels =
    !hasLanguageModels &&
    !canUseCloudFormatting &&
    selectedModelId !== cloudFormattingOptionValue;
  const showNoFormattingModel = !selectedModelId && hasFormattingOptions;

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

  const handleFormattingModelChange = useCallback(
    (modelId: string) => {
      if (!modelId) {
        return;
      }

      const currentModelId =
        formatterConfig?.modelId || defaultLanguageModelQuery.data || "";

      if (modelId === currentModelId) {
        return;
      }

      const nextConfig: FormatterConfig = {
        enabled: formatterConfig?.enabled ?? false,
        modelId,
        fallbackModelId: formatterConfig?.fallbackModelId,
      };

      if (modelId !== cloudFormattingOptionValue) {
        nextConfig.fallbackModelId = modelId;
      } else if (
        !nextConfig.fallbackModelId &&
        currentModelId &&
        currentModelId !== cloudFormattingOptionValue
      ) {
        nextConfig.fallbackModelId = currentModelId;
      }

      setFormatterConfigMutation.mutate(nextConfig);
    },
    [
      formatterConfig,
      cloudFormattingOptionValue,
      defaultLanguageModelQuery.data,
      setFormatterConfigMutation,
    ],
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
    selectedModelId,
    formattingOptions,
    selectedModelLabel,
    cloudFallbackLabel,

    // Derived booleans
    disableFormattingToggle,
    hasFormattingOptions,
    showCloudRequiresSpeech,
    showCloudRequiresAuth,
    showCloudReady,
    showNoLanguageModels,
    showNoFormattingModel,

    // Handlers
    handleFormattingEnabledChange,
    handleFormattingModelChange,
    handleCloudLogin,

    // Loading state
    isLoginPending: loginMutation.isPending,
  };
}
