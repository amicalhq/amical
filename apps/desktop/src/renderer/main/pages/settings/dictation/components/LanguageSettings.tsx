import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Combobox as ComboboxBase,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
  useComboboxAnchor,
} from "@/components/ui/combobox-base";
import {
  AVAILABLE_LANGUAGES,
  isCloudOnlyLanguage,
  labelForLanguage as labelFor,
  oneCodePerLanguage,
} from "@/constants/languages";
import { Cloud } from "lucide-react";
import { useState, useRef } from "react";
import { useHasChanged } from "@/hooks/useHasChanged";
import { api } from "@/trpc/react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

export function LanguageSettings({ inModal = false }: { inModal?: boolean }) {
  const { t } = useTranslation();
  const utils = api.useUtils();

  const { data: dictationSettings, isLoading } =
    api.settings.getDictationSettings.useQuery();

  const updateDictationSettings = api.settings.setDictationSettings.useMutation(
    {
      onSuccess: () => utils.settings.getDictationSettings.invalidate(),
    },
  );

  const [languages, setLanguages] = useState<string[]>(["en"]);
  const [autoDetect, setAutoDetect] = useState(true);

  const isNewSettings = useHasChanged(dictationSettings);
  if (isNewSettings && dictationSettings) {
    setLanguages(dictationSettings.languages);
    setAutoDetect(dictationSettings.autoDetectEnabled);
  }

  const persist = async (next: {
    autoDetectEnabled: boolean;
    languages: string[];
  }) => {
    try {
      await updateDictationSettings.mutateAsync(next);
    } catch (error) {
      setLanguages(dictationSettings?.languages ?? []);
      setAutoDetect(dictationSettings?.autoDetectEnabled ?? true);
      console.error("Failed to update dictation settings:", error);
    }
  };

  const handleAutoDetectChange = async (enabled: boolean) => {
    setAutoDetect(enabled);
    await persist({ autoDetectEnabled: enabled, languages });
  };

  const handleLanguagesChange = async (next: string[]) => {
    const resolved = oneCodePerLanguage(next);
    setLanguages(resolved);
    await persist({ autoDetectEnabled: autoDetect, languages: resolved });
  };

  const disabled = autoDetect || isLoading || updateDictationSettings.isPending;
  const busy = isLoading || updateDictationSettings.isPending;

  const anchor = useComboboxAnchor();
  const portalContainer = useRef<HTMLDivElement | null>(null);
  const languageCodes = AVAILABLE_LANGUAGES.filter(
    (l) => l.value !== "auto",
  ).map((l) => l.value);

  return (
    <div ref={portalContainer}>
      <div className="flex items-center justify-between mb-2">
        <div>
          <Label className="text-base font-semibold text-foreground">
            {t("settings.dictation.language.autoDetect.label")}
          </Label>
          <p className="text-xs text-muted-foreground mb-2">
            {t("settings.dictation.language.autoDetect.description")}
          </p>
        </div>
        <Switch
          checked={autoDetect}
          onCheckedChange={handleAutoDetectChange}
          disabled={busy}
        />
      </div>

      <div className="mt-6 border-border border rounded-md p-4">
        <div className="flex items-start justify-between gap-16">
          <Label className="text-sm font-medium text-foreground shrink-0">
            {t("settings.dictation.language.languagesLabel")}
          </Label>
          <div
            className={cn(
              "min-w-0 flex-1 flex justify-end",
              disabled && "opacity-50",
            )}
          >
            <ComboboxBase
              multiple
              items={languageCodes}
              value={languages}
              onValueChange={handleLanguagesChange}
              itemToStringLabel={(code: string) => labelFor(code)}
              disabled={disabled}
            >
              <ComboboxChips ref={anchor} className="w-fit max-w-full min-w-0">
                <ComboboxValue>
                  {(values: string[]) => (
                    <>
                      {values.map((code) => (
                        <ComboboxChip key={code}>
                          {labelFor(code)}
                          {isCloudOnlyLanguage(code) && (
                            <Cloud
                              className="size-3 text-muted-foreground"
                              aria-hidden="true"
                            />
                          )}
                        </ComboboxChip>
                      ))}
                      <ComboboxChipsInput
                        placeholder={t(
                          "settings.dictation.language.languagesPlaceholder",
                        )}
                      />
                    </>
                  )}
                </ComboboxValue>
              </ComboboxChips>
              {/* In a modal, the dropdown must portal inside the dialog —
                  a body portal is unclickable under Radix's pointer-events
                  lock and its clicks dismiss the dialog. */}
              <ComboboxContent
                anchor={anchor}
                align="end"
                className="data-[chips=true]:min-w-max"
                container={inModal ? portalContainer : undefined}
              >
                <ComboboxEmpty>
                  {t("settings.dictation.language.noResults")}
                </ComboboxEmpty>
                <ComboboxList>
                  {(code: string) => (
                    <ComboboxItem key={code} value={code}>
                      {labelFor(code)}
                      {isCloudOnlyLanguage(code) && (
                        <Cloud
                          className="ml-auto size-3.5 text-muted-foreground"
                          aria-hidden="true"
                        />
                      )}
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxContent>
            </ComboboxBase>
          </div>
        </div>
        <p className="mt-3 flex items-center gap-1 text-xs text-muted-foreground">
          <Cloud className="size-3" aria-hidden="true" />
          {t("settings.dictation.language.cloudOnlyHint")}
        </p>
      </div>
    </div>
  );
}
