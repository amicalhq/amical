import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { createQueryClient } from "@/trpc/query-client";
import { api, trpcClient } from "@/trpc/react";
import { initializeRendererI18n } from "@/renderer/lib/initialize-i18n";
import {
  captureRendererException,
  initializeRendererPostHog,
} from "@/renderer/lib/posthog";
import { RendererErrorBoundary } from "@/renderer/lib/renderer-error-boundary";
import { NoteRecordingWindow } from "./NoteRecordingWindow";
import "@/styles/globals.css";

const queryClient = createQueryClient();

const bootstrap = async () => {
  await initializeRendererPostHog("noteRecording");
  const i18n = await initializeRendererI18n();

  createRoot(document.getElementById("root")!).render(
    <I18nextProvider i18n={i18n}>
      <RendererErrorBoundary surface="noteRecording">
        <api.Provider client={trpcClient} queryClient={queryClient}>
          <QueryClientProvider client={queryClient}>
            <NoteRecordingWindow />
          </QueryClientProvider>
        </api.Provider>
      </RendererErrorBoundary>
    </I18nextProvider>,
  );
};

void bootstrap().catch((error) => {
  console.error("Failed to initialize the note recording window", error);
  captureRendererException(error, {
    error_context: "renderer_bootstrap_failed",
    surface: "noteRecording",
  });
});
