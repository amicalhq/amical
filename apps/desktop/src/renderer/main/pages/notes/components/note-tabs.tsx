import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useHasChanged } from "@/hooks/useHasChanged";
import { useTranslation } from "react-i18next";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { MeetingNoteState } from "@/services/meeting-notes/transcript-store";
import { RecordingNotices } from "./recording-notices";
import { SummaryTab } from "./summary-tab";
import { isCapturing } from "./transcript-lines";
import { TranscriptTab } from "./transcript-tab";

export const NOTE_TABS = ["summary", "transcript", "notes"] as const;
export type NoteTab = (typeof NOTE_TABS)[number];

type NoteTabsProps = {
  noteId: string;
  /** Null until the state of this note is here. */
  state: MeetingNoteState | null;
  /** The tab that opens; without it, the state of the note says it. */
  initialTab?: NoteTab;
  onTabChange?: (tab: NoteTab) => void;
  /**
   * For a window that does not scroll as a whole: gets the tab that is open,
   * and gives it back in the area under the tabs that scrolls.
   */
  scrollArea?: (content: ReactNode) => ReactNode;
  /** The editor of the note: the "My notes" tab. */
  children: ReactNode;
};

/** The user has the cursor in a text of the note. */
const isWriting = () =>
  document.hasFocus() && !!document.activeElement?.closest(".note-editor");

/**
 * A note with a recording or a summary gets tabs; a plain note shows only its
 * editor. The editor has the same place in the tree in both cases, so it
 * stays mounted when the first recording starts and when the tab changes.
 * Another note needs another key.
 */
export function NoteTabs({
  noteId,
  state,
  initialTab,
  onTabChange,
  scrollArea,
  children,
}: NoteTabsProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<NoteTab>(initialTab ?? "notes");
  const isNewInitialTab = useHasChanged(initialTab);
  if (isNewInitialTab && initialTab) setTab(initialTab);
  const recordings = state?.recordings ?? [];
  const meeting = recordings.length > 0 || !!state?.summary.view;
  const capturing = recordings.some(isCapturing);

  // The first state of a note says which tab opens: the summary, when there
  // is one, one is on its way, or it failed. During a recording, "My notes".
  const [opened, setOpened] = useState(false);
  if (state && !opened) {
    setOpened(true);
    const { view, generation, failed } = state.summary;
    if (!initialTab && !capturing && (view || generation || failed))
      setTab("summary");
  }

  // After the recording comes its summary. The user who writes goes on.
  const captured = useRef(false);
  useEffect(() => {
    if (captured.current && !capturing && !isWriting()) setTab("summary");
    captured.current = capturing;
  }, [capturing]);

  const shown = meeting ? tab : "notes";
  const tabChanged = useEffectEvent((next: NoteTab) => onTabChange?.(next));
  useEffect(() => tabChanged(shown), [shown]);

  const content = (
    <>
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
    </>
  );

  return (
    <Tabs
      value={shown}
      onValueChange={(value) => setTab(value as NoteTab)}
      className={cn(scrollArea && "min-h-0 flex-1")}
    >
      {state && (
        <RecordingNotices
          noteId={noteId}
          notices={state.recording.notices}
          className={cn(scrollArea && "max-h-[40%] overflow-y-auto")}
        />
      )}
      {meeting && (
        <TabsList className="ml-4 shrink-0">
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
      {scrollArea ? scrollArea(content) : content}
    </Tabs>
  );
}
