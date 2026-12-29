import { useState, useEffect, useEffectEvent, useRef } from "react";
import { api } from "@/trpc/react";
import { useTranslation } from "react-i18next";
import { Cpu, AlertCircle } from "lucide-react";
import { OnboardingLayout } from "../shared/OnboardingLayout";
import { NavigationButtons } from "../shared/NavigationButtons";
import { Tile, SkipPill } from "../shared/ui";
import { useApplyOnboardingModel } from "../shared/useApplyOnboardingModel";
import {
  findInstalledLocalModel,
  getAvailableModelName,
} from "@/constants/models";
import { OnboardingScreen } from "../../../../types/onboarding";

interface DownloadScreenProps {
  onNext: () => void;
  onBack: () => void;
}

const formatMB = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(0)}`;

/**
 * Local setup step: download the recommended on-device speech model. Auto-starts
 * if no whisper model is present, streams progress, and unlocks Continue at
 * 100% (or immediately if a model is already installed). (Absorbs the local
 * branch of the former ModelSetupModal.)
 */
export function DownloadScreen({ onNext, onBack }: DownloadScreenProps) {
  const { t } = useTranslation();
  const [progress, setProgress] = useState(0);
  const [info, setInfo] = useState<{
    downloaded: number;
    total: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);

  const { data: recommendedModelId } =
    api.onboarding.getRecommendedLocalModel.useQuery();
  const { mutateAsync: downloadModel } = api.models.downloadModel.useMutation();
  const { data: downloadedModels } = api.models.getDownloadedModels.useQuery();

  const installedModel = findInstalledLocalModel(downloadedModels);
  const ready = progress >= 100 || !!installedModel;
  const modelName =
    installedModel?.name ||
    installedModel?.id ||
    (recommendedModelId && getAvailableModelName(recommendedModelId)) ||
    "Whisper";

  api.models.onDownloadProgress.useSubscription(undefined, {
    onData: (data) => {
      if (data.modelId === recommendedModelId) {
        setProgress(data.progress.progress);
        setInfo({
          downloaded: data.progress.bytesDownloaded || 0,
          total: data.progress.totalBytes || 0,
        });
      }
    },
    onError: (err) => console.error("Download progress error:", err),
  });

  const startDownload = () => {
    if (!recommendedModelId) return;
    downloadModel({ modelId: recommendedModelId }).catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      setError(t("onboarding.download.error", { message }));
    });
  };

  // Auto-start the download once, unless a whisper model is already installed.
  // Waits for the recommendation to resolve — starting against a fallback id
  // would download the wrong model and leave the progress subscription
  // filtering on the real one.
  const autoStart = useEffectEvent(startDownload);
  useEffect(() => {
    if (!downloadedModels || !recommendedModelId || startedRef.current) return;
    startedRef.current = true;
    if (!findInstalledLocalModel(downloadedModels)) autoStart();
  }, [downloadedModels, recommendedModelId]);

  const pct = Math.round(progress);

  // Local model is selected once the download is ready, before the try-it segment.
  useApplyOnboardingModel(ready);

  return (
    <OnboardingLayout
      screen={OnboardingScreen.Download}
      title={t("onboarding.download.title")}
      subtitle={t("onboarding.download.subtitle")}
      footer={
        <NavigationButtons
          onBack={onBack}
          onNext={onNext}
          disableNext={!ready}
        />
      }
    >
      <div className="w-full max-w-[480px] animate-ob-rise rounded-2xl border border-border bg-card p-5.5">
        <div className="mb-[17px] flex items-center gap-3.25">
          <Tile className="size-11 bg-brand/10 text-brand-accent dark:bg-brand/15">
            <Cpu size={22} />
          </Tile>
          <div>
            <b className="block text-sm font-semibold">{modelName}</b>
            <span className="text-sm text-muted-foreground">
              {t("onboarding.download.modelTag")}
            </span>
          </div>
        </div>

        {error ? (
          <div className="flex items-center gap-2 text-xs leading-snug text-destructive [&_svg]:shrink-0">
            <AlertCircle size={16} />
            {error}
            <SkipPill
              className="ml-auto"
              onClick={() => {
                setError(null);
                startDownload();
              }}
            >
              {t("onboarding.download.retry")}
            </SkipPill>
          </div>
        ) : (
          <>
            <div className="h-2 overflow-hidden rounded-full bg-muted">
              <div
                className="block h-full rounded-full bg-linear-to-r from-brand to-brand/70 w-(--progress) transition-all duration-300 ease-linear"
                style={
                  {
                    "--progress": `${ready ? 100 : pct}%`,
                  } as React.CSSProperties
                }
              />
            </div>
            <div className="mt-[9px] flex justify-between text-xs text-muted-foreground">
              <span>
                {installedModel
                  ? t("onboarding.download.alreadyInstalled")
                  : ready
                    ? t("onboarding.download.ready")
                    : `${pct}%`}
              </span>
              <span>
                {info
                  ? `${formatMB(info.downloaded)} / ${formatMB(info.total)} MB`
                  : ""}
              </span>
            </div>
          </>
        )}
      </div>
    </OnboardingLayout>
  );
}
