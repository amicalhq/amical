import { useEffect, useState, type ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { MeetingNoteState } from "@/services/meeting-notes/transcript-store";
import { TranscriptTab } from "./transcript-tab";

type NoteTab = "summary" | "transcript" | "notes";

type NoteTabsProps = {
  noteId: string;
  recordings: MeetingNoteState["recordings"];
  /** The editor of the note: the "My notes" tab. */
  children: ReactNode;
};

/**
 * A note with a recording gets tabs; a plain note shows only its editor. The
 * editor has the same place in the tree in both cases, so it stays mounted
 * when the first recording starts and when the tab changes.
 */
export function NoteTabs({ noteId, recordings, children }: NoteTabsProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<NoteTab>("notes");
  useEffect(() => setTab("notes"), [noteId]);
  const meeting = recordings.length > 0;

  return (
    <Tabs
      value={meeting ? tab : "notes"}
      onValueChange={(value) => setTab(value as NoteTab)}
    >
      {meeting && (
        <TabsList className="ml-4">
          <TabsTrigger value="summary">
            {t("settings.notes.meeting.tabs.summary")}
          </TabsTrigger>
          <TabsTrigger value="transcript">
            {t("settings.notes.meeting.tabs.transcript")}
          </TabsTrigger>
          <TabsTrigger value="notes">
            {t("settings.notes.meeting.tabs.notes")}
          </TabsTrigger>
        </TabsList>
      )}
      {meeting && (
        <>
          <TabsContent value="summary">
            <div className="mx-4 mt-2 space-y-2 rounded-lg border border-dashed p-6 text-center">
              <Sparkles className="mx-auto h-8 w-8 text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                {t("settings.notes.meeting.summary.emptyTitle")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("settings.notes.meeting.summary.emptyDescription")}
              </p>
            </div>
          </TabsContent>
          <TabsContent value="transcript">
            <TranscriptTab recordings={recordings} />
          </TabsContent>
        </>
      )}
      <TabsContent
        value="notes"
        forceMount
        // The editor takes the focus, not the panel around it.
        tabIndex={-1}
        className="data-[state=inactive]:hidden"
      >
        {children}
      </TabsContent>
    </Tabs>
  );
}
