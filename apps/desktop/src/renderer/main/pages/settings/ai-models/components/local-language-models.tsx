import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TooltipProvider } from "@/components/ui/tooltip";
import { api } from "@/trpc/react";
import { useLocalModelSupported } from "@/hooks/useLocalModelSupported";
import {
  PROVIDER_TYPES,
  getProviderDisplayName,
} from "@/constants/provider-types";
import { getLocalLanguageModelSelectionKey } from "@/utils/model-selection";
import { AccuracyRating, SpeedRating } from "./model-ratings";
import { LocalModelAction } from "./local-model-action";
import { ModelFeatureIcons } from "./model-feature-icons";
import { useLocalModelActions } from "../hooks/use-local-model-actions";
import { DeleteModelDialog } from "./delete-model-dialog";
import { LocalLanguageModelMemorySetting } from "./local-language-model-memory-setting";

/** Downloadable language models run on this computer (llama.cpp). */
const PROVIDER_LABEL = getProviderDisplayName(PROVIDER_TYPES.localLlama);

export default function LocalLanguageModels() {
  const { t } = useTranslation();
  const utils = api.useUtils();

  const availableQuery = api.models.getAvailableLanguageModels.useQuery();
  const languageModelsQuery = api.models.getModels.useQuery({
    type: "language",
  });
  const defaultModelQuery = api.models.getDefaultModel.useQuery({
    type: "language",
  });
  const { localSupported } = useLocalModelSupported();

  const refreshModels = () => {
    utils.models.getModels.invalidate({ type: "language" });
    utils.models.getDefaultModel.invalidate({ type: "language" });
    // A download can pick the formatting model.
    utils.settings.getFormatterConfig.invalidate();
  };
  const modelActions = useLocalModelActions(refreshModels);
  const setDefaultModelMutation = api.models.setDefaultModel.useMutation({
    onSuccess: () => {
      utils.models.getDefaultModel.invalidate({ type: "language" });
    },
    onError: (error) => {
      console.error("Failed to set default language model:", error);
      toast.error(
        t("settings.aiModels.defaultModel.toast.updateFailed", {
          modelType: t("settings.aiModels.modelTypes.language"),
        }),
      );
    },
  });

  const downloaded = new Set(
    (languageModelsQuery.data ?? [])
      .filter((model) => model.providerType === PROVIDER_TYPES.localLlama)
      .map((model) => model.id),
  );
  const selectDefault = (selectionKey: string) => {
    setDefaultModelMutation.mutate({ type: "language", modelId: selectionKey });
  };

  return (
    <div>
      <Label className="text-lg font-semibold mb-2 block">
        {t("settings.aiModels.speech.availableModels")}
      </Label>
      <p className="text-sm text-muted-foreground mb-3">
        {t("settings.aiModels.language.local.description")}
      </p>
      <div className="divide-y border rounded-md bg-muted/30">
        <TooltipProvider>
          <RadioGroup
            value={defaultModelQuery.data ?? ""}
            onValueChange={selectDefault}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    {t("settings.aiModels.speech.table.model")}
                  </TableHead>
                  <TableHead>
                    {t("settings.aiModels.speech.table.features")}
                  </TableHead>
                  <TableHead>
                    {t("settings.aiModels.speech.table.speed")}
                  </TableHead>
                  <TableHead>
                    {t("settings.aiModels.language.local.table.quality")}
                  </TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(availableQuery.data ?? []).map((model) => {
                  const isDownloaded = downloaded.has(model.id);
                  const selectionKey = getLocalLanguageModelSelectionKey(
                    model.id,
                  );
                  const isDefault = defaultModelQuery.data === selectionKey;
                  const canSelect = isDownloaded && localSupported;
                  return (
                    <TableRow
                      key={model.id}
                      className={`hover:bg-muted/50 ${canSelect ? "cursor-pointer" : ""}`}
                      onClick={() => canSelect && selectDefault(selectionKey)}
                    >
                      <TableCell>
                        <div className="flex items-center space-x-3">
                          <RadioGroupItem
                            value={selectionKey}
                            id={`local-language-${model.id}`}
                            disabled={!canSelect}
                          />
                          <div>
                            <div className="flex items-center gap-2">
                              <Label
                                htmlFor={`local-language-${model.id}`}
                                className="font-semibold cursor-pointer"
                              >
                                {model.name}
                              </Label>
                              {isDefault && (
                                <Badge
                                  variant="secondary"
                                  className="text-[10px] px-1.5 py-0"
                                >
                                  {t(
                                    "settings.aiModels.language.local.default",
                                  )}
                                </Badge>
                              )}
                            </div>
                            <div className="flex items-center gap-2 text-sm text-muted-foreground mt-1">
                              <Avatar className="w-4 h-4">
                                <AvatarImage
                                  src="/icons/models/local.svg"
                                  alt={t(
                                    "settings.aiModels.speech.providerIconAlt",
                                    { provider: PROVIDER_LABEL },
                                  )}
                                />
                                <AvatarFallback className="text-xs">
                                  {PROVIDER_LABEL.charAt(0)}
                                </AvatarFallback>
                              </Avatar>
                              <span>{PROVIDER_LABEL}</span>
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <ModelFeatureIcons features={model.features} />
                      </TableCell>
                      <TableCell>
                        <SpeedRating rating={model.speed} />
                      </TableCell>
                      <TableCell>
                        <AccuracyRating rating={model.accuracy} />
                      </TableCell>
                      <TableCell>
                        <LocalModelAction
                          modelId={model.id}
                          modelName={model.name}
                          sizeFormatted={model.sizeFormatted}
                          isDownloaded={isDownloaded}
                          progress={modelActions.downloadProgress[model.id]}
                          localSupported={localSupported}
                          onDownload={modelActions.onDownload}
                          onCancel={modelActions.onCancel}
                          onDelete={modelActions.onDelete}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </RadioGroup>
        </TooltipProvider>
      </div>
      <p className="text-xs text-muted-foreground mt-2">
        {t("settings.aiModels.language.local.footnote")}
      </p>
      <LocalLanguageModelMemorySetting />

      <DeleteModelDialog {...modelActions.deleteDialog} />
    </div>
  );
}
