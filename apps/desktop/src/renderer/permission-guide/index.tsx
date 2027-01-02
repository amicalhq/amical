import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { createQueryClient } from "@/trpc/query-client";
import { api, trpcClient } from "@/trpc/react";
import { ThemeProvider } from "@/components/theme-provider";
import { initializeRendererI18n } from "@/renderer/lib/initialize-i18n";
import { PermissionGuide } from "./PermissionGuide";
import "@/styles/globals.css";

const queryClient = createQueryClient();

async function bootstrap() {
  const i18n = await initializeRendererI18n();
  // Chromium needs the language to break Japanese lines between words.
  document.documentElement.lang = i18n.language;
  createRoot(document.getElementById("root")!).render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <api.Provider client={trpcClient} queryClient={queryClient}>
          <QueryClientProvider client={queryClient}>
            <PermissionGuide />
          </QueryClientProvider>
        </api.Provider>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

void bootstrap();
