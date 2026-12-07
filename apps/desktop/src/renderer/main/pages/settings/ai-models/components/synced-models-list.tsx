"use client";
import { useState, useEffect } from "react";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Trash2 } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { api } from "@/trpc/react";
import { toast } from "sonner";
import type { Model } from "@/db/schema";
import { useTranslation } from "react-i18next";
import { PROVIDER_TYPES } from "@/constants/provider-types";
import {
  findModelBySelectionValue,
  getModelSelectionKey,
} from "@/utils/model-selection";

interface SyncedModelsListProps {
  modelType: "language" | "embedding";
  title?: string;
  /** Selection key of the formatting model, to mark its row. */
  formattingModelId: string;
}

export default function SyncedModelsList({
  modelType,
  title,
  formattingModelId,
}: SyncedModelsListProps) {
  const { t } = useTranslation();
  const resolvedTitle = title ?? t("settings.aiModels.syncedModels.title");

  // Local state
  const [syncedModels, setSyncedModels] = useState<Model[]>([]);

  // Dialog states
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [modelToDelete, setModelToDelete] = useState<string>("");

  // tRPC queries and mutations
  const utils = api.useUtils();
  const syncedModelsQuery = api.models.getSyncedProviderModels.useQuery();
  const defaultLanguageModelQuery =
    api.models.getDefaultLanguageModel.useQuery();
  const defaultEmbeddingModelQuery =
    api.models.getDefaultEmbeddingModel.useQuery();

  const removeProviderModelMutation =
    api.models.removeProviderModel.useMutation({
      onSuccess: () => {
        utils.models.getSyncedProviderModels.invalidate();
        toast.success(t("settings.aiModels.syncedModels.toast.removed"));
      },
      onError: (error) => {
        console.error("Failed to remove model:", error);
        toast.error(t("settings.aiModels.syncedModels.toast.removeFailed"));
      },
    });

  // Only clears the default when its model is removed; the default is not
  // shown here.
  const setDefaultLanguageModelMutation =
    api.models.setDefaultLanguageModel.useMutation({
      onSuccess: () => {
        utils.models.getDefaultLanguageModel.invalidate();
      },
      onError: (error) => {
        console.error("Failed to clear default language model:", error);
      },
    });

  const setDefaultEmbeddingModelMutation =
    api.models.setDefaultEmbeddingModel.useMutation({
      onSuccess: () => {
        utils.models.getDefaultEmbeddingModel.invalidate();
      },
      onError: (error) => {
        console.error("Failed to clear default embedding model:", error);
      },
    });

  // Load synced models
  useEffect(() => {
    if (syncedModelsQuery.data) {
      // Downloaded local models are listed in the Local tab.
      let filteredModels = syncedModelsQuery.data.filter(
        (model) => model.providerType !== PROVIDER_TYPES.localLlama,
      );

      // For embedding models, only show Ollama models
      if (modelType === "embedding") {
        filteredModels = syncedModelsQuery.data.filter(
          (model) => model.providerType === PROVIDER_TYPES.ollama,
        );
      }

      setSyncedModels(filteredModels);
    }
  }, [syncedModelsQuery.data, modelType]);

  const defaultModel =
    modelType === "language"
      ? defaultLanguageModelQuery.data
      : defaultEmbeddingModelQuery.data;

  // Delete confirmation functions
  const openDeleteDialog = (modelId: string) => {
    setModelToDelete(modelId);
    setDeleteDialogOpen(true);
  };

  const confirmDelete = () => {
    if (modelToDelete) {
      handleRemoveModel(modelToDelete);
      setDeleteDialogOpen(false);
      setModelToDelete("");
    }
  };

  const cancelDelete = () => {
    setDeleteDialogOpen(false);
    setModelToDelete("");
  };

  const handleRemoveModel = (modelId: string) => {
    removeProviderModelMutation.mutate({ modelId });

    // Clear default if removing the default model
    if (defaultModel === modelId) {
      if (modelType === "language") {
        setDefaultLanguageModelMutation.mutate({ modelId: null });
      } else {
        setDefaultEmbeddingModelMutation.mutate({ modelId: null });
      }
    }
  };

  return (
    <>
      {/* Model Table */}
      <div>
        <Label className="text-lg font-semibold mb-2 block">
          {resolvedTitle}
        </Label>
        {syncedModels.length === 0 ? (
          <div className="border rounded-md p-8 text-center text-muted-foreground">
            <p>{t("settings.aiModels.syncedModels.empty.title")}</p>
            <p className="text-sm mt-1">
              {t("settings.aiModels.syncedModels.empty.description")}
            </p>
          </div>
        ) : (
          <div className="divide-y border rounded-md bg-muted/30">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    {t("settings.aiModels.syncedModels.table.name")}
                  </TableHead>
                  <TableHead>
                    {t("settings.aiModels.syncedModels.table.provider")}
                  </TableHead>
                  <TableHead>
                    {t("settings.aiModels.syncedModels.table.size")}
                  </TableHead>
                  <TableHead>
                    {t("settings.aiModels.syncedModels.table.context")}
                  </TableHead>
                  <TableHead>
                    {t("settings.aiModels.syncedModels.table.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {syncedModels.map((model) => {
                  const selectionKey = getModelSelectionKey(
                    model.providerInstanceId,
                    model.type,
                    model.id,
                  );

                  return (
                    <TableRow key={selectionKey}>
                      <TableCell className="font-medium">
                        <div className="flex items-center gap-2">
                          {model.name}
                          {selectionKey === formattingModelId && (
                            <Badge
                              variant="secondary"
                              className="text-[10px] px-1.5 py-0"
                            >
                              {t("settings.dictation.formatting.modelLabel")}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>{model.provider}</TableCell>
                      <TableCell>
                        {model.size ||
                          t("settings.aiModels.syncedModels.table.unknown")}
                      </TableCell>
                      <TableCell>{model.context}</TableCell>
                      <TableCell>
                        <TooltipProvider>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                size="icon"
                                variant="ghost"
                                onClick={() => openDeleteDialog(selectionKey)}
                              >
                                <Trash2 className="w-4 h-4 text-destructive" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent>
                              <p>
                                {t(
                                  "settings.aiModels.syncedModels.table.remove",
                                )}
                              </p>
                            </TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      {/* Delete Confirmation Dialog */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("settings.aiModels.syncedModels.deleteDialog.title")}
            </DialogTitle>
            <DialogDescription>
              {t("settings.aiModels.syncedModels.deleteDialog.description", {
                modelName:
                  findModelBySelectionValue(syncedModels, modelToDelete)
                    ?.name ?? "",
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={cancelDelete}>
              {t("settings.aiModels.syncedModels.deleteDialog.cancel")}
            </Button>
            <Button variant="destructive" onClick={confirmDelete}>
              {t("settings.aiModels.syncedModels.deleteDialog.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
