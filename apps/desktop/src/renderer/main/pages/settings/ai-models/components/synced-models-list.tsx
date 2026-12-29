"use client";
import { useState } from "react";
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
import { useTranslation } from "react-i18next";
import { PROVIDER_TYPES } from "@/constants/provider-types";
import {
  findModelBySelectionValue,
  getModelSelectionKey,
} from "@/utils/model-selection";

interface SyncedModelsListProps {
  modelType: "language" | "embedding";
  title?: string;
  /** Selection key of the default language model, to mark its row. */
  defaultModelId: string;
}

export default function SyncedModelsList({
  modelType,
  title,
  defaultModelId,
}: SyncedModelsListProps) {
  const { t } = useTranslation();
  const resolvedTitle = title ?? t("settings.aiModels.syncedModels.title");

  // Dialog states
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [modelToDelete, setModelToDelete] = useState<string>("");

  // tRPC queries and mutations
  const utils = api.useUtils();
  const syncedModelsQuery = api.models.getSyncedProviderModels.useQuery();

  const removeProviderModelMutation =
    api.models.removeProviderModel.useMutation({
      onSuccess: () => {
        utils.models.getSyncedProviderModels.invalidate();
        utils.models.getModels.invalidate();
        toast.success(t("settings.aiModels.syncedModels.toast.removed"));
      },
      onError: (error) => {
        console.error("Failed to remove model:", error);
        toast.error(t("settings.aiModels.syncedModels.toast.removeFailed"));
      },
    });

  // For embedding models, only show Ollama models. Downloaded local models are
  // listed in the Local tab.
  const syncedModels = (syncedModelsQuery.data ?? []).filter((model) =>
    modelType === "embedding"
      ? model.providerType === PROVIDER_TYPES.ollama
      : model.providerType !== PROVIDER_TYPES.localLlama,
  );

  // Delete confirmation functions
  const openDeleteDialog = (modelId: string) => {
    setModelToDelete(modelId);
    setDeleteDialogOpen(true);
  };

  const confirmDelete = () => {
    if (modelToDelete) {
      removeProviderModelMutation.mutate({ modelId: modelToDelete });
      setDeleteDialogOpen(false);
      setModelToDelete("");
    }
  };

  const cancelDelete = () => {
    setDeleteDialogOpen(false);
    setModelToDelete("");
  };

  return (
    <>
      {/* Model Table */}
      <div>
        <Label size="xl" className="mb-2 block">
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
                      <TableCell>
                        <div className="flex items-center gap-2 font-medium">
                          {model.name}
                          {selectionKey === defaultModelId && (
                            <Badge variant="secondary" size="sm">
                              {t("settings.aiModels.defaults.badge")}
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
                            <TooltipTrigger
                              render={
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  onClick={() => openDeleteDialog(selectionKey)}
                                  aria-label={t(
                                    "settings.aiModels.syncedModels.table.remove",
                                  )}
                                />
                              }
                            >
                              <Trash2 className="w-4 h-4 text-destructive" />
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
