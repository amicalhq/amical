import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { MeetingNoteState } from "@/services/meeting-notes/transcript-store";
import { RecordingNotices } from "./recording-notices";
import { SummaryTab } from "./summary-tab";
import { TranscriptTab } from "./transcript-tab";

type NoteTab = "summary" | "transcript" | "notes";

type NoteTabsProps = {
  noteId: string;
  /** Null until the state of this note is here. */
  state: MeetingNoteState | null;
  /** The editor of the note: the "My notes" tab. */
  children: ReactNode;
};

/**
 * A note with a recording or a summary gets tabs; a plain note shows only its
 * editor. The editor has the same place in the tree in both cases, so it
 * stays mounted when the first recording starts and when the tab changes.
 */
export function NoteTabs({ noteId, state, children }: NoteTabsProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<NoteTab>("notes");
  useEffect(() => setTab("notes"), [noteId]);
  // The first state of a note says which tab opens: the summary, when there
  // is one or one is on its way.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!state || opened.current === noteId) return;
    opened.current = noteId;
    const { view, generation } = state.summary;
    if (view || generation) setTab("summary");
  }, [noteId, state]);
  const recordings = state?.recordings ?? [];
  const meeting = recordings.length > 0 || !!state?.summary.view;

  return (
    <Tabs
      value={meeting ? tab : "notes"}
      onValueChange={(value) => setTab(value as NoteTab)}
    >
      {state && (
        <RecordingNotices noteId={noteId} notices={state.recording.notices} />
      )}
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
      {meeting && state && (
        <>
          <TabsContent value="summary" tabIndex={-1}>
            <SummaryTab
              noteId={noteId}
              recordings={recordings}
              uploads={state.recording.uploads}
              summary={state.summary}
            />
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
