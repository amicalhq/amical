"use client";
import { Card, CardContent } from "@/components/ui/card";
import { Accordion } from "@/components/ui/accordion";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import SyncedModelsList from "../components/synced-models-list";
import DefaultModelCombobox from "../components/default-model-combobox";
import ProviderAccordion from "../components/provider-accordion";
import LocalLanguageModels from "../components/local-language-models";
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
  return (
    <Card>
      <CardContent className="space-y-6 p-6">
        {/* Default model picker */}
        <DefaultModelCombobox
          modelType="language"
          title={t("settings.aiModels.defaultModels.language")}
        />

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
            <LocalLanguageModels />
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
            />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
