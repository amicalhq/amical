import { useState } from "react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { useHasChanged } from "@/hooks/useHasChanged";
import { api } from "@/trpc/react";
import type { DownloadProgress } from "@/constants/models";

/**
 * Download, cancel and delete for a table of local models, with the live
 * download progress by model id. onDelete opens the delete dialog: render
 * <DeleteModelDialog {...deleteDialog} /> once. Calls onModelsChanged when
 * a download completes or a model is deleted.
 */
export function useLocalModelActions(onModelsChanged: () => void) {
  const { t } = useTranslation();
  const utils = api.useUtils();
  const downloadProgress = useModelDownloadProgress(onModelsChanged);
  const [modelToDelete, setModelToDelete] = useState<string | null>(null);

  const downloadMutation = api.models.downloadModel.useMutation({
    onSuccess: () => utils.models.getActiveDownloads.invalidate(),
    onError: (error) => {
      console.error("Failed to start download:", error);
      toast.error(t("settings.aiModels.speech.toast.downloadStartFailed"));
    },
  });
  // Cancel and delete refresh through their subscriptions below
  // (download-cancelled, model-deleted).
  const cancelMutation = api.models.cancelDownload.useMutation({
    onError: (error) => {
      console.error("Failed to cancel download:", error);
      toast.error(t("settings.aiModels.speech.toast.downloadCancelFailed"));
    },
  });
  const deleteMutation = api.models.deleteModel.useMutation({
    onError: (error) => {
      console.error("Failed to delete model:", error);
      toast.error(t("settings.aiModels.speech.toast.deleteFailed"));
    },
  });

  return {
    downloadProgress,
    onDownload: (modelId: string) => downloadMutation.mutate({ modelId }),
    onCancel: (modelId: string) => cancelMutation.mutate({ modelId }),
    onDelete: setModelToDelete,
    deleteDialog: {
      open: modelToDelete !== null,
      onConfirm: () => {
        if (modelToDelete) {
          deleteMutation.mutate({ modelId: modelToDelete });
        }
      },
      onClose: () => setModelToDelete(null),
    },
  };
}

/** Live progress of local model downloads, by model id. */
function useModelDownloadProgress(
  onModelsChanged: () => void,
): Record<string, DownloadProgress> {
  const { t } = useTranslation();
  const utils = api.useUtils();
  const activeDownloadsQuery = api.models.getActiveDownloads.useQuery();
  const [downloadProgress, setDownloadProgress] = useState<
    Record<string, DownloadProgress>
  >({});

  const isNewDownloads = useHasChanged(activeDownloadsQuery.data);
  if (isNewDownloads && activeDownloadsQuery.data)
    setDownloadProgress(
      Object.fromEntries(
        activeDownloadsQuery.data.map((download) => [
          download.modelId,
          download,
        ]),
      ),
    );

  const clearProgress = (modelId: string) => {
    setDownloadProgress((prev) => {
      const next = { ...prev };
      delete next[modelId];
      return next;
    });
    utils.models.getActiveDownloads.invalidate();
  };

  api.models.onDownloadProgress.useSubscription(undefined, {
    onData: ({ modelId, progress }) => {
      setDownloadProgress((prev) => ({ ...prev, [modelId]: progress }));
    },
    onError: (error) => {
      console.error("Download progress subscription error:", error);
    },
  });

  api.models.onDownloadComplete.useSubscription(undefined, {
    onData: ({ modelId }) => {
      clearProgress(modelId);
      onModelsChanged();
    },
    onError: (error) => {
      console.error("Download complete subscription error:", error);
    },
  });

  api.models.onDownloadError.useSubscription(undefined, {
    onData: ({ modelId, error }) => {
      clearProgress(modelId);
      toast.error(
        t("settings.aiModels.speech.toast.downloadFailed", { message: error }),
      );
    },
    onError: (error) => {
      console.error("Download error subscription error:", error);
    },
  });

  api.models.onDownloadCancelled.useSubscription(undefined, {
    onData: ({ modelId }) => {
      clearProgress(modelId);
    },
    onError: (error) => {
      console.error("Download cancelled subscription error:", error);
    },
  });

  api.models.onModelDeleted.useSubscription(undefined, {
    onData: () => {
      onModelsChanged();
    },
    onError: (error) => {
      console.error("Model deleted subscription error:", error);
    },
  });

  return downloadProgress;
}
