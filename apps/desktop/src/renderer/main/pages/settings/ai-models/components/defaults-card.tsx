"use client";
import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Cloud, Download, Laptop, Plug, Plus } from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { cn } from "@/lib/utils";
import { api } from "@/trpc/react";
import {
  useDefaultLanguageModel,
  type LanguageModelOption,
} from "@/hooks/useDefaultLanguageModel";

type RunsOn = LanguageModelOption["runsOn"];

const RUNS_ON_ICONS = { cloud: Cloud, local: Laptop, provider: Plug };

const WARNING_BOX =
  "rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-muted-foreground";

// Combobox value of the first Draft entry: Draft has no own model.
const NO_DRAFT_MODEL = "none";

function DefaultsRow({
  label,
  description,
  runsOn,
  control,
  children,
}: {
  label: string;
  description: string;
  runsOn: RunsOn | undefined;
  control: ReactNode;
  children?: ReactNode;
}) {
  const Icon = runsOn && RUNS_ON_ICONS[runsOn.kind];
  return (
    <div className="border-t py-4 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
        <div className="min-w-0 flex-[1_1_220px]">
          <div className="text-sm font-medium">{label}</div>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <div className="flex min-w-0 max-w-full flex-col items-end gap-1.5">
          {control}
          {runsOn && Icon && (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-xs text-muted-foreground">
              <Icon className="h-3 w-3 shrink-0" />
              <span className="truncate">{runsOn.label}</span>
            </span>
          )}
        </div>
      </div>
      {children}
    </div>
  );
}

function NoLanguageModelsHint({
  text,
  compact = false,
}: {
  text: string;
  /** Text links in place of buttons. */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const links = [
    {
      languageTab: "local",
      Icon: Download,
      label: t("settings.dictation.formatting.downloadLocalModel"),
    },
    {
      languageTab: "providers",
      Icon: Plus,
      label: t("settings.dictation.formatting.syncLanguageModels"),
    },
  ] as const;
  return (
    <div
      className={cn(
        WARNING_BOX,
        "flex flex-wrap items-center justify-between gap-x-3 gap-y-2",
      )}
    >
      <span>{text}</span>
      <div className="flex flex-wrap justify-end gap-x-3 gap-y-2">
        {links.map(({ languageTab, Icon, label }) => (
          <Link
            key={languageTab}
            to="/settings/ai-models"
            search={{ tab: "language", languageTab }}
          >
            {compact ? (
              <Button variant="link" className="h-auto p-0 text-xs">
                {label}
              </Button>
            ) : (
              <Button variant="outline" size="sm">
                <Icon className="w-4 h-4 mr-1" />
                {label}
              </Button>
            )}
          </Link>
        ))}
      </div>
    </div>
  );
}

export default function DefaultsCard() {
  const { t } = useTranslation();
  const utils = api.useUtils();
  const {
    formattingEnabled,
    defaultModelId,
    modelOptions,
    defaultModel,
    cloudFallbackModel,
    isLoaded,
    isCloudSpeechSelected,
    hasLanguageModels,
    hasModelOptions,
    showCloudRequiresSpeech,
    showCloudRequiresAuth,
    showCloudReady,
    showNoLanguageModels,
    showNoDefaultModel,
    handleDefaultModelChange,
    handleCloudLogin,
    isLoginPending,
  } = useDefaultLanguageModel();

  const speechModelId = api.models.getSelectedModel.useQuery().data;
  const speechModels = api.models.getAvailableModels.useQuery().data;
  const modelOverridesQuery = api.models.getModelOverrides.useQuery();

  const setModelOverrideMutation = api.models.setModelOverride.useMutation({
    onMutate: async ({ useCase, modelId }) => {
      await utils.models.getModelOverrides.cancel();
      const previousOverrides = utils.models.getModelOverrides.getData();
      utils.models.getModelOverrides.setData(undefined, {
        ...previousOverrides,
        [useCase]: modelId ?? undefined,
      });
      return { previousOverrides };
    },
    onError: (error, _input, context) => {
      if (context?.previousOverrides) {
        utils.models.getModelOverrides.setData(
          undefined,
          context.previousOverrides,
        );
      }
      console.error("Failed to save the Draft model:", error);
      toast.error(t("settings.aiModels.defaults.draft.saveFailed"));
    },
    onSettled: () => {
      utils.models.getModelOverrides.invalidate();
    },
  });

  const cloudLabel = t("settings.dictation.formatting.cloudOptionLabel");
  const runsOnCloud: RunsOn = { kind: "cloud", label: cloudLabel };
  const none = t("settings.aiModels.defaults.none");

  const speechModelName = speechModels?.find(
    (model) => model.id === speechModelId,
  )?.name;
  const speechRunsOn: RunsOn | undefined = !speechModelName
    ? undefined
    : isCloudSpeechSelected
      ? runsOnCloud
      : {
          kind: "local",
          label: t("settings.dictation.formatting.localGroup"),
        };

  // Without an own model, Amical Cloud writes the Draft when it transcribes.
  // Else the default language model does, or the model before Amical Cloud.
  const draftDefault =
    defaultModel?.runsOn.kind === "cloud" ? cloudFallbackModel : defaultModel;
  const deviceOptions = modelOptions.filter(
    (option) => option.runsOn.kind !== "cloud",
  );
  const draftModel = deviceOptions.find(
    (option) => option.value === modelOverridesQuery.data?.draft,
  );
  const draftOptions: ComboboxOption[] = [
    {
      value: NO_DRAFT_MODEL,
      label: isCloudSpeechSelected
        ? cloudLabel
        : t("settings.aiModels.defaults.draft.useDefault", {
            model: draftDefault?.name ?? none,
          }),
    },
    ...deviceOptions,
  ];
  const draftRunsOn =
    draftModel?.runsOn ??
    (isCloudSpeechSelected ? runsOnCloud : draftDefault?.runsOn);
  const showDraftHints = isLoaded && modelOverridesQuery.isSuccess;
  const draftHasNoModel = !isCloudSpeechSelected && !hasLanguageModels;

  const handleDraftModelChange = (value: string) => {
    // The combobox sends "" when the user picks the selected entry again.
    if (!value) {
      return;
    }
    setModelOverrideMutation.mutate({
      useCase: "draft",
      modelId: value === NO_DRAFT_MODEL ? null : value,
    });
  };

  return (
    <Card className="mb-6">
      <CardContent>
        <div className="mb-2">
          <div className="text-lg font-semibold">
            {t("settings.aiModels.defaults.title")}
          </div>
          <p className="text-sm text-muted-foreground">
            {t("settings.aiModels.defaults.description")}
          </p>
        </div>

        <DefaultsRow
          label={t("settings.aiModels.defaults.speech.label")}
          description={t("settings.aiModels.defaults.speech.description")}
          runsOn={speechRunsOn}
          control={
            <div className="flex min-w-0 max-w-full items-center gap-3">
              <span className="truncate text-sm">
                {speechModelName ?? none}
              </span>
              <Link to="/settings/ai-models" search={{ tab: "speech" }}>
                <Button variant="outline" size="sm">
                  {t("settings.aiModels.defaults.change")}
                </Button>
              </Link>
            </div>
          }
        />

        <DefaultsRow
          label={t("settings.aiModels.defaults.language.label")}
          description={t("settings.aiModels.defaults.language.description")}
          runsOn={defaultModel?.runsOn}
          control={
            <Combobox
              options={modelOptions}
              value={defaultModelId}
              onChange={handleDefaultModelChange}
              placeholder={t("settings.dictation.formatting.modelPlaceholder")}
              disabled={!hasModelOptions}
            />
          }
        >
          {/* The hints are about formatting, so only while it is on. */}
          {formattingEnabled && (
            <div className="mt-3 space-y-3 empty:hidden">
              {showCloudRequiresSpeech && (
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                  <span>
                    {t("settings.dictation.formatting.requiresCloudSpeech")}
                  </span>
                  <Link to="/settings/ai-models" search={{ tab: "speech" }}>
                    <Button variant="outline" size="sm">
                      {t("settings.dictation.formatting.switchSpeechModel")}
                    </Button>
                  </Link>
                </div>
              )}
              {showCloudRequiresAuth && (
                <div className="flex items-center justify-between rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                  <span>{t("settings.dictation.formatting.signInCloud")}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleCloudLogin}
                    disabled={isLoginPending}
                  >
                    {t("settings.dictation.formatting.signIn")}
                  </Button>
                </div>
              )}
              {showCloudReady && (
                <p className="text-xs text-muted-foreground">
                  {cloudFallbackModel
                    ? t("settings.dictation.formatting.cloudReadyFallback", {
                        model: cloudFallbackModel.label,
                      })
                    : t("settings.dictation.formatting.cloudReadyNoFallback")}
                </p>
              )}
              {showNoDefaultModel && (
                <div className={WARNING_BOX}>
                  {t("settings.dictation.formatting.noDefaultModel")}
                </div>
              )}
              {showNoLanguageModels && (
                <NoLanguageModelsHint
                  text={t("settings.dictation.formatting.noLanguageModels")}
                />
              )}
            </div>
          )}
        </DefaultsRow>

        <DefaultsRow
          label={t("settings.aiModels.defaults.draft.label")}
          description={t("settings.aiModels.defaults.draft.description")}
          runsOn={draftRunsOn}
          control={
            <Combobox
              options={draftOptions}
              value={draftModel?.value ?? NO_DRAFT_MODEL}
              onChange={handleDraftModelChange}
              placeholder={t("settings.dictation.formatting.modelPlaceholder")}
              disabled={draftHasNoModel}
            />
          }
        >
          {showDraftHints && draftHasNoModel && (
            <div className="mt-3">
              <NoLanguageModelsHint
                text={t("settings.aiModels.defaults.draft.noLanguageModels")}
                compact
              />
            </div>
          )}
          {showDraftHints && !draftHasNoModel && !draftRunsOn && (
            <div className={cn(WARNING_BOX, "mt-3")}>
              {t("settings.aiModels.defaults.draft.noModel")}
            </div>
          )}
        </DefaultsRow>
      </CardContent>
    </Card>
  );
}
