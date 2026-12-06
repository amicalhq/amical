import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/trpc/react";
import {
  DEFAULT_LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES,
  LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES,
  type LocalLanguageModelUnloadMinutes,
} from "@/constants/models";

const OPTION_LABELS = {
  0: "settings.aiModels.language.local.keepInMemory.options.always",
  10: "settings.aiModels.language.local.keepInMemory.options.minutes10",
  30: "settings.aiModels.language.local.keepInMemory.options.minutes30",
  60: "settings.aiModels.language.local.keepInMemory.options.hour1",
} as const satisfies Record<LocalLanguageModelUnloadMinutes, string>;

/** How long the local language model stays in memory without use. */
export function LocalLanguageModelMemorySetting() {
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

  const minutes =
    (mutation.isPending
      ? mutation.variables.localLanguageModelUnloadMinutes
      : settingsQuery.data?.transcription?.localLanguageModelUnloadMinutes) ??
    DEFAULT_LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES;

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-6 mt-6">
      <div className="min-w-0 flex-1">
        <Label htmlFor="local-language-model-memory">
          {t("settings.aiModels.language.local.keepInMemory.label")}
        </Label>
        <p className="text-sm text-muted-foreground">
          {t("settings.aiModels.language.local.keepInMemory.description")}
        </p>
      </div>
      <Select
        value={String(minutes)}
        disabled={!settingsQuery.data}
        onValueChange={(value) =>
          mutation.mutate({
            localLanguageModelUnloadMinutes: Number(
              value,
            ) as LocalLanguageModelUnloadMinutes,
          })
        }
      >
        <SelectTrigger className="w-[240px]" id="local-language-model-memory">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES.map((option) => (
            <SelectItem key={option} value={String(option)}>
              {t(OPTION_LABELS[option])}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
