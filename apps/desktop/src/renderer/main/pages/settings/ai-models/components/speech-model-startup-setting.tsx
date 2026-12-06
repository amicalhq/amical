import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { api } from "@/trpc/react";

/** Load the local speech model when the app starts (on by default). */
export function SpeechModelStartupSetting() {
  const { t } = useTranslation();
  const utils = api.useUtils();
  const settingsQuery = api.settings.getSettings.useQuery();
  const mutation = api.settings.updateTranscriptionSettings.useMutation({
    onSuccess: () => {
      utils.settings.getSettings.invalidate();
      toast.success(t("settings.advanced.toast.settingsUpdated"));
    },
    onError: (error) => {
      console.error("Failed to update transcription settings:", error);
      toast.error(t("settings.advanced.toast.settingsUpdateFailed"));
    },
  });

  const checked = mutation.isPending
    ? mutation.variables.preloadSpeechModel !== false
    : settingsQuery.data?.transcription?.preloadSpeechModel !== false;

  return (
    <div className="flex items-center justify-between gap-4 border-t pt-6">
      <div>
        <Label htmlFor="load-speech-model-at-startup">
          {t("settings.aiModels.speech.loadAtStartup.label")}
        </Label>
        <p className="text-sm text-muted-foreground">
          {t("settings.aiModels.speech.loadAtStartup.description")}
        </p>
      </div>
      <Switch
        id="load-speech-model-at-startup"
        checked={checked}
        disabled={!settingsQuery.data}
        onCheckedChange={(value) =>
          mutation.mutate({ preloadSpeechModel: value })
        }
      />
    </div>
  );
}
