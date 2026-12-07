"use client";
import { Link } from "@tanstack/react-router";
import { Card, CardContent } from "@/components/ui/card";
import { Accordion } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import SyncedModelsList from "../components/synced-models-list";
import ProviderAccordion from "../components/provider-accordion";
import LocalLanguageModels from "../components/local-language-models";
import { useFormattingSettings } from "../../dictation/hooks/use-formatting-settings";
import { useTranslation } from "react-i18next";
import { REMOTE_PROVIDERS } from "@/constants/remote-providers";

type LanguageSection = "local" | "providers";

export default function LanguageTab({
  section,
  onSectionChange,
}: {
  section: LanguageSection;
  onSectionChange: (section: LanguageSection) => void;
}) {
  const { t } = useTranslation();
  // The formatting model is chosen in Dictation; this tab only shows it.
  const { selectedModelId, selectedModelLabel } = useFormattingSettings();

  return (
    <Card>
      <CardContent className="space-y-6 p-6">
        <div className="flex items-center justify-between gap-4 border-b pb-5">
          <div className="min-w-0">
            <div className="text-sm font-medium">
              {t("settings.dictation.formatting.modelLabel")}
            </div>
            <p className="text-xs text-muted-foreground">
              {t("settings.aiModels.language.formattingModel.description")}
            </p>
          </div>
          <div className="flex min-w-0 items-center gap-3">
            <span className="truncate text-sm">
              {selectedModelLabel ??
                t("settings.aiModels.language.formattingModel.none")}
            </span>
            <Link to="/settings/dictation">
              <Button variant="outline" size="sm">
                {t("settings.aiModels.language.formattingModel.change")}
              </Button>
            </Link>
          </div>
        </div>

        <Tabs
          value={section}
          onValueChange={(value) => onSectionChange(value as LanguageSection)}
          className="w-full"
        >
          <TabsList className="mb-4">
            <TabsTrigger value="local">
              {t("settings.aiModels.language.tabs.local")}
            </TabsTrigger>
            <TabsTrigger value="providers">
              {t("settings.aiModels.language.tabs.providers")}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="local">
            <LocalLanguageModels formattingModelId={selectedModelId} />
          </TabsContent>

          <TabsContent value="providers" className="space-y-6">
            {/* Providers Accordions */}
            <Accordion type="multiple" className="w-full">
              <ProviderAccordion
                provider={REMOTE_PROVIDERS.openRouter}
                modelType="language"
              />
              <ProviderAccordion
                provider={REMOTE_PROVIDERS.ollama}
                modelType="language"
              />
              <ProviderAccordion
                provider={REMOTE_PROVIDERS.openAICompatible}
                modelType="language"
              />
            </Accordion>

            {/* Synced Models List */}
            <SyncedModelsList
              modelType="language"
              title={t("settings.aiModels.syncedModels.title")}
              formattingModelId={selectedModelId}
            />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
