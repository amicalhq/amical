"use client";
import { useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import {
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { normalizeOpenAICompatibleBaseURL } from "@/utils/provider-utils";
import { cn } from "@/lib/utils";
import type { AppSettingsData } from "@/db/schema";
import { useHasChanged } from "@/hooks/useHasChanged";
import { api } from "@/trpc/react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import SyncModelsDialog from "./sync-models-dialog";
import {
  LANGUAGE_ENDPOINTS,
  REMOTE_PROVIDERS,
  type RemoteProvider,
} from "@/constants/remote-providers";

interface ProviderAccordionProps {
  provider: RemoteProvider;
  modelType: "language" | "embedding";
}

/** The saved connection of a provider, for the fields. Null: not connected. */
function savedConnection(
  provider: RemoteProvider,
  {
    openRouter,
    ollama,
    openAICompatible,
  }: NonNullable<AppSettingsData["modelProvidersConfig"]>,
): { input: string; baseURL: string } | null {
  if (provider === REMOTE_PROVIDERS.openRouter)
    return openRouter?.apiKey
      ? { input: openRouter.apiKey, baseURL: "" }
      : null;
  if (provider === REMOTE_PROVIDERS.ollama)
    return ollama?.url ? { input: ollama.url, baseURL: "" } : null;
  return openAICompatible?.apiKey && openAICompatible.baseURL
    ? { input: openAICompatible.apiKey, baseURL: openAICompatible.baseURL }
    : null;
}

export default function ProviderAccordion({
  provider,
  modelType,
}: ProviderAccordionProps) {
  const { t } = useTranslation();
  const utils = api.useUtils();

  const [status, setStatus] = useState<"connected" | "disconnected">(
    "disconnected",
  );
  const [inputValue, setInputValue] = useState("");
  const [baseURLValue, setBaseURLValue] = useState("");
  const [isValidating, setIsValidating] = useState(false);
  const [validationError, setValidationError] = useState("");
  const [syncDialogOpen, setSyncDialogOpen] = useState(false);
  const [removeProviderDialogOpen, setRemoveProviderDialogOpen] =
    useState(false);

  const modelProvidersConfigQuery =
    api.settings.getModelProvidersConfig.useQuery();

  const providerLabel =
    provider === REMOTE_PROVIDERS.openRouter
      ? t("settings.aiModels.providers.openRouter")
      : provider === REMOTE_PROVIDERS.ollama
        ? t("settings.aiModels.providers.ollama")
        : t("settings.aiModels.providers.openAICompatible");

  const invalidateProviderQueries = () => {
    utils.settings.getModelProvidersConfig.invalidate();
    utils.models.getSyncedProviderModels.invalidate();
    utils.models.getModels.invalidate();
    utils.models.getDefaultEmbeddingModel.invalidate();
  };

  const handleConfigSaved = () => {
    toast.success(
      t("settings.aiModels.provider.toast.configSaved", {
        provider: providerLabel,
      }),
    );
    invalidateProviderQueries();
  };

  const handleConfigSaveFailed = () => {
    toast.error(
      t("settings.aiModels.provider.toast.configSaveFailed", {
        provider: providerLabel,
      }),
    );
  };

  const setOpenRouterConfigMutation =
    api.settings.setOpenRouterConfig.useMutation({
      onSuccess: handleConfigSaved,
      onError: (error) => {
        console.error("Failed to save OpenRouter config:", error);
        handleConfigSaveFailed();
      },
    });

  const setOllamaConfigMutation = api.settings.setOllamaConfig.useMutation({
    onSuccess: handleConfigSaved,
    onError: (error) => {
      console.error("Failed to save Ollama config:", error);
      handleConfigSaveFailed();
    },
  });

  const setOpenAICompatibleConfigMutation =
    api.settings.setOpenAICompatibleConfig.useMutation({
      onSuccess: handleConfigSaved,
      onError: (error) => {
        console.error("Failed to save OpenAI-compatible config:", error);
        handleConfigSaveFailed();
      },
    });

  const handleValidationSuccess = (success: boolean, error?: string) => {
    setIsValidating(false);

    if (success) {
      if (provider === REMOTE_PROVIDERS.openRouter) {
        setOpenRouterConfigMutation.mutate({ apiKey: inputValue.trim() });
      } else if (provider === REMOTE_PROVIDERS.ollama) {
        setOllamaConfigMutation.mutate({ url: inputValue.trim() });
      } else {
        setOpenAICompatibleConfigMutation.mutate({
          apiKey: inputValue.trim(),
          baseURL: baseURLValue.trim(),
        });
      }

      setValidationError("");
      toast.success(
        t("settings.aiModels.provider.toast.validated", {
          provider: providerLabel,
        }),
      );
      return;
    }

    setValidationError(
      error || t("settings.aiModels.provider.validationFailed"),
    );
    toast.error(
      t("settings.aiModels.provider.toast.validationFailed", {
        provider: providerLabel,
        message: error || "",
      }),
    );
  };

  const handleValidationError = (error: { message: string }) => {
    setIsValidating(false);
    setValidationError(error.message);
    toast.error(
      t("settings.aiModels.provider.toast.validationError", {
        provider: providerLabel,
        message: error.message,
      }),
    );
  };

  const validateOpenRouterMutation =
    api.models.validateOpenRouterConnection.useMutation({
      onSuccess: (result) =>
        handleValidationSuccess(result.success, result.error),
      onError: handleValidationError,
    });

  const validateOllamaMutation =
    api.models.validateOllamaConnection.useMutation({
      onSuccess: (result) =>
        handleValidationSuccess(result.success, result.error),
      onError: handleValidationError,
    });

  const validateOpenAICompatibleMutation =
    api.models.validateOpenAICompatibleConnection.useMutation({
      onSuccess: (result) =>
        handleValidationSuccess(result.success, result.error),
      onError: handleValidationError,
    });

  const handleProviderRemoved = () => {
    invalidateProviderQueries();
    setStatus("disconnected");
    setInputValue("");
    setBaseURLValue("");
    toast.success(
      t("settings.aiModels.provider.toast.removed", {
        provider: providerLabel,
      }),
    );
  };

  const handleProviderRemoveFailed = () => {
    toast.error(
      t("settings.aiModels.provider.toast.removeFailed", {
        provider: providerLabel,
      }),
    );
  };

  const removeOpenRouterProviderMutation =
    api.models.removeOpenRouterProvider.useMutation({
      onSuccess: handleProviderRemoved,
      onError: (error) => {
        console.error("Failed to remove OpenRouter provider:", error);
        handleProviderRemoveFailed();
      },
    });

  const removeOllamaProviderMutation =
    api.models.removeOllamaProvider.useMutation({
      onSuccess: handleProviderRemoved,
      onError: (error) => {
        console.error("Failed to remove Ollama provider:", error);
        handleProviderRemoveFailed();
      },
    });

  const removeOpenAICompatibleProviderMutation =
    api.models.removeOpenAICompatibleProvider.useMutation({
      onSuccess: handleProviderRemoved,
      onError: (error) => {
        console.error("Failed to remove OpenAI-compatible provider:", error);
        handleProviderRemoveFailed();
      },
    });

  const config = modelProvidersConfigQuery.data;
  const isNewConfig = useHasChanged(config);
  if (isNewConfig && config) {
    const saved = savedConnection(provider, config);
    setInputValue(saved?.input ?? "");
    setBaseURLValue(saved?.baseURL ?? "");
    setStatus(saved ? "connected" : "disconnected");
  }

  const handleConnect = () => {
    const trimmedInput = inputValue.trim();
    const trimmedBaseURL = baseURLValue.trim();

    if (provider === REMOTE_PROVIDERS.openAICompatible) {
      if (!trimmedInput || !trimmedBaseURL) {
        return;
      }
    } else if (!trimmedInput) {
      return;
    }

    if (provider === REMOTE_PROVIDERS.openRouter) {
      setIsValidating(true);
      setValidationError("");
      validateOpenRouterMutation.mutate({ apiKey: trimmedInput });
      return;
    }

    if (provider === REMOTE_PROVIDERS.ollama) {
      setIsValidating(true);
      setValidationError("");
      validateOllamaMutation.mutate({ url: trimmedInput });
      return;
    }

    setIsValidating(true);
    setValidationError("");
    validateOpenAICompatibleMutation.mutate({
      apiKey: trimmedInput,
      baseURL: trimmedBaseURL,
    });
  };

  const confirmRemoveProvider = () => {
    if (provider === REMOTE_PROVIDERS.openRouter) {
      removeOpenRouterProviderMutation.mutate();
    } else if (provider === REMOTE_PROVIDERS.ollama) {
      removeOllamaProviderMutation.mutate();
    } else {
      removeOpenAICompatibleProviderMutation.mutate();
    }

    setRemoveProviderDialogOpen(false);
  };

  const canConnect =
    provider === REMOTE_PROVIDERS.openAICompatible
      ? Boolean(inputValue.trim() && baseURLValue.trim())
      : Boolean(inputValue.trim());

  const endpoint = LANGUAGE_ENDPOINTS.find(
    (item) => item.baseURL === normalizeOpenAICompatibleBaseURL(baseURLValue),
  );
  const items = [
    { value: "custom", label: t("settings.aiModels.provider.customEndpoint") },
    ...LANGUAGE_ENDPOINTS,
  ];
  const fieldsLocked = status === "connected" || isValidating;

  const providerValue = provider.toLowerCase().replace(/\s+/g, "-");

  const statusIndicator = (providerStatus: "connected" | "disconnected") => (
    <Badge
      variant={
        providerStatus === "connected" ? "success" : "outline-destructive"
      }
    >
      <span
        className={cn(
          "w-2 h-2 rounded-full inline-block animate-pulse mr-1",
          providerStatus === "connected" ? "bg-success" : "bg-destructive",
        )}
      />
      {providerStatus === "connected"
        ? t("settings.aiModels.provider.status.connected")
        : t("settings.aiModels.provider.status.disconnected")}
    </Badge>
  );

  return (
    <>
      <AccordionItem value={providerValue}>
        <AccordionTrigger className="items-center">
          <div className="flex w-full items-center justify-between">
            <span>{providerLabel}</span>
            {/* The wrapper keeps the underline of the trigger off the badge. */}
            <div className="mr-2">{statusIndicator(status)}</div>
          </div>
        </AccordionTrigger>
        <AccordionContent>
          {/* Room for the focus ring of the fields. */}
          <div className="flex flex-col gap-4 p-1">
            {provider === REMOTE_PROVIDERS.openAICompatible &&
              modelType === "language" &&
              status === "disconnected" && (
                <div className="flex flex-wrap items-center gap-3">
                  <Select
                    items={items}
                    value={endpoint?.value ?? "custom"}
                    disabled={isValidating}
                    onValueChange={(value) => {
                      const next = LANGUAGE_ENDPOINTS.find(
                        (item) => item.value === value,
                      );
                      setBaseURLValue(next?.baseURL ?? "");
                      setInputValue("");
                      setValidationError("");
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label={t(
                        "settings.aiModels.provider.endpointPreset",
                      )}
                      className="min-w-40 max-w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {items.map(({ value, label }) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  {endpoint && (
                    <a
                      href={endpoint.keyURL}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-8 items-center gap-1 rounded-sm text-sm underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {t("settings.aiModels.provider.getApiKey")}
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                    </a>
                  )}
                </div>
              )}
            <div className="flex flex-col md:flex-row md:items-center gap-4">
              {provider === REMOTE_PROVIDERS.openAICompatible ? (
                <>
                  <Input
                    type="text"
                    placeholder={t(
                      "settings.aiModels.provider.placeholders.openAICompatibleBaseURL",
                    )}
                    value={baseURLValue}
                    onChange={(e) => {
                      if (endpoint) setInputValue("");
                      setBaseURLValue(e.target.value);
                      setValidationError("");
                    }}
                    className="max-w-xs"
                    disabled={fieldsLocked}
                  />
                  <Input
                    type="password"
                    placeholder={t(
                      "settings.aiModels.provider.placeholders.openAICompatibleApiKey",
                    )}
                    value={inputValue}
                    onChange={(e) => setInputValue(e.target.value)}
                    className="max-w-xs"
                    disabled={fieldsLocked}
                  />
                </>
              ) : (
                <Input
                  type={
                    provider === REMOTE_PROVIDERS.openRouter
                      ? "password"
                      : "text"
                  }
                  placeholder={t(
                    provider === REMOTE_PROVIDERS.openRouter
                      ? "settings.aiModels.provider.placeholders.openRouter"
                      : "settings.aiModels.provider.placeholders.ollama",
                  )}
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  className="max-w-xs"
                  disabled={fieldsLocked}
                />
              )}

              {status === "disconnected" ? (
                <Button
                  variant="outline"
                  onClick={handleConnect}
                  disabled={!canConnect || isValidating}
                >
                  {isValidating ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {t("settings.aiModels.provider.buttons.validating")}
                    </>
                  ) : (
                    t("settings.aiModels.provider.buttons.connect")
                  )}
                </Button>
              ) : (
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    onClick={() => setSyncDialogOpen(true)}
                  >
                    {t("settings.aiModels.provider.buttons.syncModels")}
                  </Button>
                  <Button
                    variant="outline-destructive"
                    onClick={() => setRemoveProviderDialogOpen(true)}
                  >
                    {t("settings.aiModels.provider.buttons.removeProvider")}
                  </Button>
                </div>
              )}
            </div>

            {validationError && (
              <p className="text-xs text-destructive">{validationError}</p>
            )}
          </div>
        </AccordionContent>
      </AccordionItem>

      <SyncModelsDialog
        open={syncDialogOpen}
        onOpenChange={setSyncDialogOpen}
        provider={provider}
        modelType={modelType}
      />

      <Dialog
        open={removeProviderDialogOpen}
        onOpenChange={setRemoveProviderDialogOpen}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("settings.aiModels.provider.removeDialog.title")}
            </DialogTitle>
            <DialogDescription>
              {t("settings.aiModels.provider.removeDialog.description", {
                provider: providerLabel,
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setRemoveProviderDialogOpen(false)}
            >
              {t("settings.aiModels.provider.removeDialog.cancel")}
            </Button>
            <Button variant="destructive" onClick={confirmRemoveProvider}>
              {t("settings.aiModels.provider.removeDialog.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
