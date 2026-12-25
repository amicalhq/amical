import { RequiredUpdateGate } from "@/components/required-update-gate";
import { Toaster } from "@/components/ui/sonner";
import { AskProvider } from "@/renderer/main/components/ask/ask-context";
import { useNotesRefresh } from "@/renderer/main/hooks/use-notes-refresh";
import { usePostHog } from "@/renderer/lib/posthog";
import { NotesWindowPanel } from "./components/NotesWindowPanel";

export function NotesWidgetShell() {
  useNotesRefresh();
  usePostHog("notes");

  return (
    <>
      <RequiredUpdateGate>
        <AskProvider>
          <NotesWindowPanel />
        </AskProvider>
      </RequiredUpdateGate>
      <Toaster />
    </>
  );
}
