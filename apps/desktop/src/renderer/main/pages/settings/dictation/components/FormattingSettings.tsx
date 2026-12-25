import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Link } from "@tanstack/react-router";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useDefaultLanguageModel } from "@/hooks/useDefaultLanguageModel";
import { useTranslation } from "react-i18next";

export function FormattingSettings() {
  const { t } = useTranslation();
  const {
    formattingEnabled,
    defaultModel,
    disableFormattingToggle,
    handleFormattingEnabledChange,
  } = useDefaultLanguageModel();

  return (
    <div className="">
      <div className="flex items-center justify-between mb-2">
        <div>
          <Label className="text-base font-semibold text-foreground">
            {t("settings.dictation.formatting.label")}
          </Label>
          <p className="text-xs text-muted-foreground mb-2">
            {t("settings.dictation.formatting.description")}
          </p>
        </div>
        <Tooltip delayDuration={100}>
          <TooltipTrigger asChild>
            <div>
              <Switch
                checked={formattingEnabled}
                onCheckedChange={handleFormattingEnabledChange}
                disabled={disableFormattingToggle}
              />
            </div>
          </TooltipTrigger>
          {disableFormattingToggle && (
            <TooltipContent className="max-w-sm text-center">
              {t("settings.dictation.formatting.disabledTooltip")}
            </TooltipContent>
          )}
        </Tooltip>
      </div>

      {/* Shown also when formatting is off: other features use this model. */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-md border border-border p-4">
        <span className="min-w-0 truncate text-sm">
          {t("settings.dictation.formatting.usesDefaultModel", {
            model: defaultModel?.label ?? t("settings.aiModels.defaults.none"),
          })}
        </span>
        <Link to="/settings/ai-models">
          <Button variant="link" className="h-auto p-0 text-xs">
            {t("settings.aiModels.defaults.change")}
          </Button>
        </Link>
      </div>
    </div>
  );
}
