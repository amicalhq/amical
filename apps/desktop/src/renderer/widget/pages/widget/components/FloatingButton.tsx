import React, {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  type ReactNode,
  type RefObject,
} from "react";
import { NotebookPen, Check, X } from "lucide-react";
import { RippleWaveform } from "@/components/RippleWaveform";
import type { RecordingStatus } from "@/hooks/useRecording";
import {
  useLiveTextProblem,
  useNoteWindowEnabled,
  type RunningNoteRecording,
} from "@/hooks/use-note-recording";
import { recordingNoticeMessage } from "@/renderer/main/pages/notes/components/recording-notice-message";
import { api } from "@/trpc/react";
import { formatElapsed } from "@/utils/format-elapsed";
import { PILL_HEIGHT_VAR } from "../../../components/ToasterWrapper";
import { setPassThroughReason } from "../../../pass-through";
import { useTranslation } from "react-i18next";
import { KeycapSentence, KEYS_SENTINEL } from "@/components/keycap-sentence";
import { dictationState, pillState, type PillState } from "./pill-state";
import {
  DraftPen,
  IdleActions,
  NoteAtRest,
  NoteControls,
  NoteFinishing,
  NoteSign,
  PILL_ZONES,
  TimeLeft,
  WritingDots,
  type PillZone,
} from "./PillParts";

const DEBOUNCE_DELAY = 100; // milliseconds
// The pill sits where the cursor often passes, so wait before the hint shows.
const HINT_DELAY = 500; // milliseconds
// The first label of the actions waits a moment; the next ones come at once.
const LABEL_DELAY = 150; // milliseconds

const HEIGHTS: Partial<Record<PillState, number>> = { idle: 8, recording: 16 };
// The label is above its part, at the sides of the actions.
const ACTION_LABEL_PLACES: Partial<Record<PillZone, string>> = {
  record: "ml-[-49px]",
  newNote: "ml-[49px]",
};

type ControlButtonProps = {
  label: string;
  onClick: (e: React.MouseEvent) => void;
};

// Stop = commit: finish + transcribe + paste
const StopButton: React.FC<ControlButtonProps> = ({ label, onClick }) => (
  <button
    onClick={onClick}
    className="flex items-center justify-center w-[16px] h-[16px] rounded-full bg-widget-control transition-colors hover:bg-widget-control/90"
    aria-label={label}
    title={label}
  >
    <Check
      className="w-[13px] h-[13px] text-widget-control-foreground"
      strokeWidth={3.5}
    />
  </button>
);

// Dismiss = discard: abort + save audio to history, no paste
const DismissButton: React.FC<ControlButtonProps> = ({ label, onClick }) => (
  <button
    onClick={onClick}
    className="flex items-center justify-center w-[16px] h-[16px] rounded-full bg-widget-control-muted transition-colors hover:bg-widget-control-muted/80"
    aria-label={label}
    title={label}
  >
    <X
      className="w-[13px] h-[13px] text-widget-control-muted-foreground"
      strokeWidth={3.5}
    />
  </button>
);

interface FloatingButtonProps {
  recordingStatus: RecordingStatus;
  audioLevelRef: RefObject<number>;
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<void>;
  dismissRecording: () => Promise<void>;
  // False while a toast or feed card is on screen; the hint stays hidden.
  hintAllowed: boolean;
  /** The note recording that runs, or that is being saved. */
  note: RunningNoteRecording | null;
  /** Records into a new note. Null where recording is not available. */
  recordNote: { starting: boolean; start: () => void } | null;
  /** The review of a draft is open: it shows the dictation itself. */
  reviewOpen: boolean;
}

const stopTimer = (timer: RefObject<NodeJS.Timeout | null>) => {
  if (timer.current) clearTimeout(timer.current);
  timer.current = null;
};

export const FloatingButton: React.FC<FloatingButtonProps> = ({
  recordingStatus,
  audioLevelRef,
  startRecording,
  stopRecording,
  dismissRecording,
  hintAllowed,
  note,
  recordNote,
  reviewOpen,
}) => {
  const { t } = useTranslation();
  const [isHovered, setIsHovered] = useState(false);
  const isHoveredRef = useRef(isHovered);
  useLayoutEffect(() => {
    isHoveredRef.current = isHovered;
  }, [isHovered]);
  const leaveTimeoutRef = useRef<NodeJS.Timeout | null>(null); // Ref for debounce timeout
  const clickTimeRef = useRef<number | null>(null); // Track when user clicked
  const [isHintVisible, setIsHintVisible] = useState(false);
  const hintTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Refetched when a hint starts, so a binding changed in Settings shows.
  const shortcutsQuery = api.settings.getShortcuts.useQuery();
  const pushToTalkKeys = shortcutsQuery.data?.pushToTalk[0] ?? [];

  const openNotesWindow = api.widget.openNotesWindow.useMutation();
  const showContextMenu = api.widget.showContextMenu.useMutation();
  const pauseNote = api.noteRecording.pause.useMutation();
  const resumeNote = api.noteRecording.resume.useMutation();
  const stopNote = api.noteRecording.stop.useMutation();
  const isNoteWindowEnabled = useNoteWindowEnabled();
  // After a click that changes the pill, the actions show again only when the
  // pointer comes back: a second click must not hit what is there then.
  const [isHoverSpent, setIsHoverSpent] = useState(false);
  const [zone, setZone] = useState<PillZone | null>(null);

  // Release the hover pass-through reason if the FAB unmounts mid-hover (e.g.
  // a draft review takes over the widget), so it can't pin the window
  // clickable after the FAB is gone.
  useEffect(() => {
    return () => {
      setPassThroughReason("hover", false);
      if (hintTimeoutRef.current) {
        clearTimeout(hintTimeoutRef.current);
      }
    };
  }, []);

  const hideHint = () => {
    stopTimer(hintTimeoutRef);
    setIsHintVisible(false);
  };

  if (recordingStatus.state !== "idle" && isHintVisible) {
    setIsHintVisible(false);
  }
  useEffect(() => {
    if (recordingStatus.state !== "idle") stopTimer(hintTimeoutRef);
  }, [recordingStatus.state]);

  const dictation = reviewOpen ? "idle" : dictationState(recordingStatus);
  const isRecording = dictation === "talking";
  const isHandsFreeMode = recordingStatus.mode === "hands-free";
  const state = pillState({
    dictation,
    notePhase: note?.phase ?? null,
    noteStarts: recordNote?.starting ?? false,
    hovered: isHovered && !(isHoverSpent && recordNote !== null),
    canRecord: recordNote !== null,
  });
  // Draft (instruct) session: show a distinct indicator while dictating + processing.
  const isDraft = recordingStatus.isDraft;

  // Track when recording state changes to "recording" after a click
  useEffect(() => {
    if (recordingStatus.state === "recording" && clickTimeRef.current) {
      const timeSinceClick = performance.now() - clickTimeRef.current;
      console.log(
        `FAB: Recording state became 'recording' ${timeSinceClick.toFixed(2)}ms after user click`,
      );
      clickTimeRef.current = null; // Reset
    }
  }, [recordingStatus.state]);

  // Handler for widget click to start recording in hands-free mode
  const handleButtonClick = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    hideHint();
    const clickTime = performance.now();
    clickTimeRef.current = clickTime;
    console.log("FAB: Button clicked at", clickTime);
    console.log("FAB: Current status:", recordingStatus);

    if (recordingStatus.state === "idle") {
      const startRecordingCallTime = performance.now();
      await startRecording();
      const startRecordingReturnTime = performance.now();
      console.log(
        `FAB: startRecording() call took ${(startRecordingReturnTime - startRecordingCallTime).toFixed(2)}ms to return`,
      );
      console.log("FAB: Started hands-free recording");
    } else {
      console.log("FAB: Already recording, ignoring click");
      clickTimeRef.current = null; // Reset since we're not starting
    }
  };

  // Handler for stop button in hands-free mode
  const handleStopClick = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation(); // Prevent triggering the main button click
    setIsHoverSpent(true);
    console.log("FAB: Stopping hands-free recording");
    await stopRecording();
  };

  // Handler for dismiss button in hands-free mode
  const handleDismissClick = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsHoverSpent(true);
    console.log("FAB: Dismissing recording");
    await dismissRecording();
  };

  /** Opens a note in the note window; without an id, a new one. */
  const openNote = async (noteId?: string) => {
    if (!isNoteWindowEnabled) {
      return;
    }
    try {
      await openNotesWindow.mutateAsync(noteId ? { noteId } : undefined);
      // The main process gives all clicks to the apps below when the window
      // opens. The pointer is still on the pill.
      if (isHoveredRef.current) setPassThroughReason("hover", true);
    } catch (error) {
      console.error("Failed to open notes window widget", error);
    }
  };

  // Right-click opens the native widget menu (main builds it). Idle only.
  const handleContextMenu = async (e: React.MouseEvent) => {
    e.preventDefault();
    if (recordingStatus.state !== "idle") {
      return;
    }
    hideHint();
    try {
      await showContextMenu.mutateAsync();
    } catch (error) {
      console.error("Failed to show the widget menu", error);
    }
    // A native menu can swallow mouseleave, so drop hover; a mouse move over
    // the pill restores it.
    endHover();
  };

  const endHover = () => {
    setIsHovered(false);
    setIsHoverSpent(false);
    setZone(null);
    // Drop only the hover reason; the controller keeps the widget clickable
    // if a toast or draft review still needs it.
    setPassThroughReason("hover", false);
  };

  // Debounced mouse leave handler
  const handleMouseLeave = () => {
    hideHint();
    if (leaveTimeoutRef.current) {
      clearTimeout(leaveTimeoutRef.current);
    }
    leaveTimeoutRef.current = setTimeout(endHover, DEBOUNCE_DELAY);
  };

  // Mouse enter handler - clears any pending leave timeout
  const handleMouseEnter = () => {
    if (leaveTimeoutRef.current) {
      clearTimeout(leaveTimeoutRef.current);
      leaveTimeoutRef.current = null;
    }
    setIsHovered(true);
    // Make the widget clickable while hovered.
    setPassThroughReason("hover", true);
    if (
      recordingStatus.state === "idle" &&
      !isHintVisible &&
      !hintTimeoutRef.current
    ) {
      void shortcutsQuery.refetch();
      hintTimeoutRef.current = setTimeout(
        () => {
          hintTimeoutRef.current = null;
          setIsHintVisible(true);
        },
        recordNote ? LABEL_DELAY : HINT_DELAY,
      );
    }
  };

  const handleMouseMove = () => {
    if (!isHovered) {
      handleMouseEnter();
    }
  };

  const liveTextProblem = useLiveTextProblem(note);
  const { data: noteTitle } = api.noteRecording.noteTitle.useQuery(
    { noteId: note?.noteId ?? "" },
    { enabled: state === "controls" },
  );

  const dictateHint = pushToTalkKeys.length > 0 && (
    <KeycapSentence
      className="whitespace-nowrap"
      sentence={t("widget.hint.dictate", { keys: KEYS_SENTINEL })}
      codes={pushToTalkKeys}
      kbdClassName="rounded border border-white/20 bg-white/15 px-1 py-px font-mono text-2xs font-semibold"
    />
  );

  // The text above the pill.
  const renderLabel = (): ReactNode => {
    if (state === "hover") return isHintVisible && dictateHint;
    if (state === "actions") {
      if (!isHintVisible || !zone || recordNote?.starting) return null;
      return zone === "dictate" ? dictateHint : t(PILL_ZONES[zone]);
    }
    if (state !== "controls" || !note) return null;
    if (zone === "dictate") return dictateHint;
    // The same button is both, also under a pointer that stays.
    if (zone === "pause" || zone === "resume")
      return t(PILL_ZONES[note.phase === "paused" ? "resume" : "pause"]);
    if (zone) return t(PILL_ZONES[zone]);
    if (note.problem)
      return t(
        recordingNoticeMessage({ kind: note.problem, supported: true }).title,
      );
    if (note.phase === "restarting") return t("noteRecording.restarting");
    if (note.timeLeftMs !== null)
      return (
        <span className="tabular-nums text-warning">
          {t("settings.notes.meeting.notice.stopsIn", {
            time: formatElapsed(note.timeLeftMs),
          })}
        </span>
      );
    if (liveTextProblem) return t(`noteRecording.${liveTextProblem}`);
    if (noteTitle === undefined) return null;
    return (
      <span className="block max-w-[240px] truncate">
        {noteTitle || t("settings.notes.untitledTitle")}
      </span>
    );
  };
  const label = hintAllowed && renderLabel();

  const openRecordedNote = () => void openNote(note?.noteId);

  const renderDictation = () => {
    // Show dismiss (✗) | waveform | stop (✓) when hands-free and recording
    if (isHandsFreeMode && isRecording) {
      return (
        <div className="flex h-full w-[100px] justify-between gap-0.5">
          <div className="h-full items-center flex ml-[5px]">
            <DismissButton
              label={t("widget.controls.cancel")}
              onClick={handleDismissClick}
            />
          </div>
          <div className="justify-center items-center flex flex-1 min-w-0">
            <RippleWaveform levelRef={audioLevelRef} isRecording />
          </div>
          <div className="h-full items-center flex mr-[5px]">
            <StopButton
              label={t("widget.controls.finish")}
              onClick={handleStopClick}
            />
          </div>
        </div>
      );
    }
    return (
      <div
        className={`flex h-full items-center justify-center ${isDraft ? "w-[116px]" : "w-[96px]"}`}
      >
        {isDraft && <DraftPen />}
        {isRecording ? (
          <RippleWaveform levelRef={audioLevelRef} isRecording />
        ) : (
          <WritingDots />
        )}
      </div>
    );
  };

  // Function to render widget content based on state
  const renderWidgetContent = (): ReactNode => {
    switch (state) {
      case "idle":
        return (
          <button
            type="button"
            className="h-full w-12"
            aria-label={t("settings.nav.dictation.title")}
            onClick={handleButtonClick}
          />
        );
      case "hover":
        return (
          <div
            className={`flex h-full ${isNoteWindowEnabled ? "w-[124px]" : "w-[96px]"}`}
          >
            <button
              className="justify-center items-center flex flex-1 gap-1 h-full"
              onClick={handleButtonClick}
            >
              <RippleWaveform levelRef={audioLevelRef} isRecording={false} />
            </button>
            {isNoteWindowEnabled && (
              <button
                className="h-full px-2 flex items-center justify-center text-white/80 hover:text-white transition-colors"
                onClick={() => void openNote()}
                aria-label={t("settings.notes.note.actions.openInNotesWindow")}
                title={t("settings.notes.note.actions.openInNotesWindow")}
              >
                <NotebookPen className="w-[14px] h-[14px]" />
              </button>
            )}
          </div>
        );
      case "actions":
        return (
          <IdleActions
            starting={recordNote?.starting ?? false}
            onRecord={() => {
              setIsHoverSpent(true);
              recordNote?.start();
            }}
            onDictate={handleButtonClick}
            onNewNote={() => void openNote()}
          />
        );
      case "talking":
      case "writing":
        return (
          <>
            {note && (
              // The recording goes on beside the dictation.
              <span className="flex items-center gap-1.25 pl-2.5">
                <span className="flex w-[10px] justify-center">
                  <NoteSign phase={note.phase} />
                </span>
                <TimeLeft note={note} />
              </span>
            )}
            {renderDictation()}
          </>
        );
      case "finishing":
        return <NoteFinishing onOpenNote={openRecordedNote} />;
      case "recording":
      case "controls":
        if (!note) return null;
        return state === "recording" ? (
          <NoteAtRest
            note={note}
            writing={dictation === "writing"}
            isDraft={isDraft}
            onOpenNote={openRecordedNote}
          />
        ) : (
          <NoteControls
            note={note}
            writing={dictation === "writing"}
            canDictate={recordingStatus.state === "idle" && !reviewOpen}
            onStop={() => {
              setIsHoverSpent(true);
              stopNote.mutate();
            }}
            onPause={() => pauseNote.mutate()}
            onResume={() => resumeNote.mutate()}
            onDictate={handleButtonClick}
            onOpenNote={openRecordedNote}
          />
        );
    }
  };

  // The pill gets the width of its content, so that each change moves.
  const contentRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(48);
  // oxlint-disable-next-line react/exhaustive-deps -- Each render can change the width. The same width ends the updates.
  useLayoutEffect(() => {
    if (contentRef.current) setWidth(contentRef.current.offsetWidth);
  });
  const height = HEIGHTS[state] ?? 24;
  // The notices of a meeting stay while the pill is used.
  const canHaveNotices = recordNote !== null;
  useLayoutEffect(() => {
    if (!canHaveNotices) return;
    const { style } = document.documentElement;
    style.setProperty(PILL_HEIGHT_VAR, `${height}px`);
    return () => {
      style.removeProperty(PILL_HEIGHT_VAR);
    };
  }, [height, canHaveNotices]);

  return (
    <div
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onMouseMove={handleMouseMove}
      onMouseOver={(event) => {
        const part = (event.target as Element).closest<HTMLElement>(
          "[data-zone]",
        );
        setZone((part?.dataset.zone as PillZone | undefined) ?? null);
      }}
      onContextMenu={handleContextMenu}
      // Dark in both themes; `dark` gives it the theme colors for that.
      className="dark pointer-events-auto relative mb-2 h-(--fab-height) w-(--fab-width) shrink-0 cursor-pointer rounded-3xl bg-black/70 shadow-md shadow-black/40 ring-1 ring-black/60 inset-ring inset-ring-white/15 backdrop-blur-md transition-all duration-200 ease-in-out select-none"
      style={
        {
          "--fab-width": `${width}px`,
          "--fab-height": `${height}px`,
        } as React.CSSProperties
      }
    >
      {label && (
        <div
          className={`pointer-events-none absolute bottom-full left-1/2 mb-2 -translate-x-1/2 whitespace-nowrap rounded-lg bg-black/85 px-2.5 py-1.5 text-xs font-medium text-white ring-1 ring-white/15 shadow-md shadow-black/40 ${(state === "actions" && zone && ACTION_LABEL_PLACES[zone]) || ""}`}
        >
          {label}
        </div>
      )}
      {/* The parts have their place at once and only the visible area grows,
          so what is under the pointer does not change during the move. */}
      <div className="absolute inset-0 flex justify-center overflow-hidden rounded-3xl">
        <div
          ref={contentRef}
          className="flex h-full w-max shrink-0 items-center"
        >
          {renderWidgetContent()}
        </div>
      </div>
    </div>
  );
};
