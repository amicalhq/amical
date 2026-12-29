import { useEffect, useCallback } from "react";
import { Plus } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { Kbd } from "@/components/ui/kbd";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { api } from "@/trpc/react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";

export function CreateNoteButton() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const utils = api.useUtils();
  const preferencesQuery = api.settings.getPreferences.useQuery();
  const isMac =
    typeof window !== "undefined" && window.electronAPI?.platform === "darwin";

  const createNoteMutation = api.notes.createNote.useMutation({
    onSuccess: async (newNote) => {
      let autoRecord = preferencesQuery.data?.autoDictateOnNewNote;
      if (autoRecord === undefined) {
        try {
          const prefs = await utils.settings.getPreferences.fetch();
          autoRecord = prefs?.autoDictateOnNewNote;
        } catch {
          autoRecord = false;
        }
      }
      navigate({
        to: "/notes/$noteId",
        params: { noteId: String(newNote.id) },
        search: autoRecord ? { autoRecord: true } : {},
      });
    },
    onError: (error) => {
      toast.error(
        t("settings.notes.toast.createFailed", { message: error.message }),
      );
    },
  });

  const onCreateNote = useCallback(() => {
    if (createNoteMutation.isPending) return;
    createNoteMutation.mutate({});
  }, [createNoteMutation]);

  // Keyboard shortcut: Cmd+N (Mac) / Ctrl+N (Windows/Linux)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "n" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onCreateNote();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onCreateNote]);

  const shortcutDisplay = isMac ? "⌘ N" : "Ctrl+N";

  return (
    <SidebarMenuButton
      variant="outline"
      onClick={onCreateNote}
      disabled={createNoteMutation.isPending}
    >
      <Plus />
      <span>{t("settings.notes.create")}</span>
      <Kbd variant="outline" className="ml-auto">
        {shortcutDisplay}
      </Kbd>
    </SidebarMenuButton>
  );
}
