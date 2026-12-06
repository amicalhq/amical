import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import AIModelsSettingsPage from "../../../pages/settings/ai-models";

const aiModelsSearchSchema = z.object({
  tab: z.enum(["speech", "language"]).optional().default("speech"),
  languageTab: z.enum(["local", "providers"]).optional().default("local"),
});

export const Route = createFileRoute("/_app/settings/ai-models")({
  validateSearch: aiModelsSearchSchema,
  component: AIModelsSettingsPage,
});
