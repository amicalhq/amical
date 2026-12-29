"use client";

import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import SpeechTab from "./tabs/SpeechTab";
import LanguageTab from "./tabs/LanguageTab";
import DefaultsCard from "./components/defaults-card";
import { useNavigate, getRouteApi } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

const routeApi = getRouteApi("/_app/settings/ai-models");

export default function AIModelsSettingsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { tab, languageTab } = routeApi.useSearch();

  return (
    <div>
      <h1 className="text-xl font-bold mb-6">{t("settings.aiModels.title")}</h1>
      <DefaultsCard />
      <Tabs
        value={tab}
        onValueChange={(newTab) => {
          navigate({
            to: "/settings/ai-models",
            search: { tab: newTab as "speech" | "language" },
          });
        }}
        className="w-full"
      >
        <TabsList activateOnFocus className="mb-6">
          <TabsTrigger value="speech">
            <span className="text-base">
              {t("settings.aiModels.tabs.speech")}
            </span>
          </TabsTrigger>
          <TabsTrigger value="language">
            <span className="text-base">
              {t("settings.aiModels.tabs.language")}
            </span>
          </TabsTrigger>
        </TabsList>
        <TabsContent value="speech">
          <SpeechTab />
        </TabsContent>
        <TabsContent value="language">
          <LanguageTab
            section={languageTab}
            onSectionChange={(section) => {
              navigate({
                to: "/settings/ai-models",
                search: { tab: "language", languageTab: section },
              });
            }}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
