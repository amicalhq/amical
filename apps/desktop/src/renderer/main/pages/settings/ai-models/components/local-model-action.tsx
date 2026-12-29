import { Download, Square, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DownloadProgress } from "@/constants/models";

/** Download, cancel (with progress ring) or delete button for a local model. */
export function LocalModelAction({
  modelId,
  modelName,
  sizeFormatted,
  isDownloaded,
  progress,
  localSupported,
  onDownload,
  onCancel,
  onDelete,
}: {
  modelId: string;
  modelName: string;
  sizeFormatted: string;
  isDownloaded: boolean;
  progress: DownloadProgress | undefined;
  localSupported: boolean;
  onDownload: (modelId: string) => void;
  onCancel: (modelId: string) => void;
  onDelete: (modelId: string) => void;
}) {
  const { t } = useTranslation();
  const isDownloading = progress?.status === "downloading";
  // The row itself is clickable (it selects the model).
  const handle =
    (action: (modelId: string) => void) => (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      action(modelId);
    };

  return (
    <div className="flex flex-col items-center space-y-1">
      {!isDownloaded && !isDownloading && localSupported && (
        <button
          type="button"
          onClick={handle(onDownload)}
          className="w-8 h-8 rounded-full bg-muted hover:bg-muted/80 flex items-center justify-center text-primary-foreground transition-colors"
          title={t("settings.aiModels.speech.actions.downloadTitle")}
          aria-label={t("settings.aiModels.speech.actions.downloadAria", {
            modelName,
          })}
        >
          <Download className="w-4 h-4 text-muted-foreground" />
        </button>
      )}
      {!isDownloaded && isDownloading && (
        <div className="relative">
          <button
            type="button"
            onClick={handle(onCancel)}
            className="w-8 h-8 rounded-full bg-warning hover:bg-warning/90 flex items-center justify-center text-warning-foreground transition-colors"
            title={t("settings.aiModels.speech.actions.cancelDownloadTitle")}
            aria-label={t(
              "settings.aiModels.speech.actions.cancelDownloadAria",
              {
                modelName,
              },
            )}
          >
            <Square className="w-4 h-4" />
          </button>
          {/* Circular Progress Ring */}
          <svg
            className="absolute inset-0 w-8 h-8 -rotate-90 pointer-events-none"
            viewBox="0 0 36 36"
          >
            <circle
              cx="18"
              cy="18"
              r="15.9155"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeDasharray="100 100"
              className="text-muted-foreground/30"
            />
            <circle
              cx="18"
              cy="18"
              r="15.9155"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeDasharray={`${Math.max(0, Math.min(100, progress.progress))} 100`}
              strokeLinecap="round"
              className="text-white transition-all duration-300"
            />
          </svg>
        </div>
      )}
      {isDownloaded && (
        <button
          type="button"
          onClick={handle(onDelete)}
          className="w-8 h-8 rounded-full bg-destructive hover:bg-destructive/90 dark:bg-destructive/60 flex items-center justify-center text-white transition-colors"
          title={t("settings.aiModels.speech.actions.deleteTitle")}
          aria-label={t("settings.aiModels.speech.actions.deleteAria", {
            modelName,
          })}
        >
          <Trash2 className="w-4 h-4" />
        </button>
      )}
      {!localSupported && (
        <span className="text-2xs text-destructive text-center">
          {t("settings.aiModels.speech.localUnsupported")}
        </span>
      )}
      <div className="text-xs text-muted-foreground text-center">
        {sizeFormatted}
      </div>
    </div>
  );
}
