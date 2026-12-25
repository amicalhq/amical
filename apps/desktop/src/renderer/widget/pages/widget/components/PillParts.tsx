import type {
  ButtonHTMLAttributes,
  FC,
  MouseEventHandler,
  ReactNode,
} from "react";
import {
  Loader2,
  Mic,
  NotebookPen,
  Pause,
  Pencil,
  Play,
  Square,
  TriangleAlert,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { LevelBars } from "@/components/LevelBars";
import type { RunningNoteRecording } from "@/hooks/use-note-recording";
import { cn } from "@/lib/utils";
import { formatElapsed } from "@/utils/format-elapsed";

/** The buttons of the pill, with their names. */
export const PILL_ZONES = {
  record: "settings.notes.meeting.recordMeeting",
  // The label above it says the key instead.
  dictate: "settings.nav.dictation.title",
  newNote: "settings.shortcuts.newNote.label",
  stop: "noteRecording.stop",
  pause: "noteRecording.pause",
  resume: "noteRecording.resume",
  openNote: "noteRecording.openNote",
} as const;
export type PillZone = keyof typeof PILL_ZONES;

// Indigo pencil marking a draft (instruct) session in the FAB (dictating + processing).
export const DraftPen: FC<{ small?: boolean }> = ({ small }) => (
  <Pencil
    className={cn(
      "text-brand shrink-0",
      // mr-2 adds gap between the glyph and the waveform/dots that follow it.
      small ? "size-[10px]" : "size-[13px] mr-2",
    )}
    strokeWidth={2}
  />
);

/** The text of a dictation is being written. */
export const WritingDots: FC<{ small?: boolean }> = ({ small }) => {
  const dot = cn(
    "bg-blue-500 rounded-full animate-bounce",
    small ? "size-[3px]" : "size-[4px]",
  );
  return (
    <div className="flex gap-[4px] items-center">
      <div className={cn(dot, "[animation-delay:-0.3s]")} />
      <div className={cn(dot, "[animation-delay:-0.15s]")} />
      <div className={dot} />
    </div>
  );
};

/** What the note recording does now, also beside a dictation. */
export const NoteSign: FC<{ phase: RunningNoteRecording["phase"] }> = ({
  phase,
}) => {
  const { t } = useTranslation();
  const name = {
    role: "img",
    "aria-label":
      phase === "recording"
        ? t("settings.notes.meeting.transcript.recording")
        : t(`noteRecording.${phase}`),
  };
  if (phase === "recording")
    return (
      <span
        {...name}
        className="size-[6px] shrink-0 animate-pulse rounded-full bg-red-500"
      />
    );
  if (phase === "paused")
    return (
      <Pause
        {...name}
        className="size-[9px] shrink-0 fill-current stroke-0 text-amber-400"
      />
    );
  return (
    <Loader2
      {...name}
      className="size-[10px] shrink-0 animate-spin"
      strokeWidth={2.6}
    />
  );
};

/** "14:32 left", in the last minutes of a note. */
export const TimeLeft: FC<{ note: RunningNoteRecording }> = ({ note }) => {
  const { t } = useTranslation();
  if (note.timeLeftMs === null) return null;
  return (
    <span
      role="timer"
      className="text-[11px] leading-none font-medium tabular-nums text-amber-400"
    >
      {t("noteRecording.timeLeft", { time: formatElapsed(note.timeLeftMs) })}
    </span>
  );
};

const Problem: FC<{ note: RunningNoteRecording }> = ({ note }) =>
  note.problem && (
    <TriangleAlert
      className="size-[11px] shrink-0 text-amber-400"
      strokeWidth={2.4}
    />
  );

/** A note records, and the pointer is somewhere else. A click opens it. */
export const NoteAtRest: FC<{
  note: RunningNoteRecording;
  writing: boolean;
  isDraft: boolean;
  onOpenNote: () => void;
}> = ({ note, writing, isDraft, onOpenNote }) => (
  <button
    type="button"
    onClick={onOpenNote}
    className="flex h-full items-center gap-[5px] px-2 text-white"
  >
    <NoteSign phase={note.phase} />
    <TimeLeft note={note} />
    {writing ? (
      <>
        {isDraft && <DraftPen small />}
        <span className="flex w-[26px] justify-center">
          <WritingDots small />
        </span>
      </>
    ) : (
      note.timeLeftMs === null && (
        <LevelBars bars={7} active={note.phase === "recording"} />
      )
    )}
    <Problem note={note} />
  </button>
);

const Divider = () => <span className="h-3 w-px shrink-0 bg-white/20" />;

const PillButton: FC<
  { zone: PillZone; children: ReactNode } & Pick<
    ButtonHTMLAttributes<HTMLButtonElement>,
    "onClick" | "disabled" | "className"
  >
> = ({ zone, className, ...props }) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-zone={zone}
      aria-label={t(PILL_ZONES[zone])}
      className={cn(
        "flex h-full w-6 items-center justify-center text-white/80 transition-colors hover:text-white disabled:opacity-35",
        className,
      )}
      {...props}
    />
  );
};

/** A note records, and the pointer is on the pill. */
export const NoteControls: FC<{
  note: RunningNoteRecording;
  writing: boolean;
  canDictate: boolean;
  onStop: () => void;
  onPause: () => void;
  onResume: () => void;
  onDictate: MouseEventHandler;
  onOpenNote: () => void;
}> = ({
  note,
  writing,
  canDictate,
  onStop,
  onPause,
  onResume,
  onDictate,
  onOpenNote,
}) => {
  const paused = note.phase === "paused";
  return (
    <div className="flex h-full items-center px-1">
      <PillButton
        zone="stop"
        className="text-red-400 hover:text-red-300"
        onClick={onStop}
      >
        <Square className="size-[10px] fill-current" />
      </PillButton>
      <PillButton
        zone={paused ? "resume" : "pause"}
        onClick={paused ? onResume : onPause}
      >
        {paused ? (
          <Play className="size-[11px] fill-current" />
        ) : (
          <Pause className="size-[11px] fill-current stroke-0" />
        )}
      </PillButton>
      <Divider />
      {/* No zone: its label is the title of the note, or what is wrong. */}
      <button
        type="button"
        onClick={onOpenNote}
        className="flex h-full min-w-[88px] items-center justify-center gap-1.5 px-[9px] text-white"
      >
        <NoteSign phase={note.phase} />
        <span
          role="timer"
          className={cn(
            "text-[11px] leading-none font-medium tabular-nums",
            paused && "text-amber-400",
          )}
        >
          {formatElapsed(note.elapsedMs)}
        </span>
        {writing ? (
          <WritingDots small />
        ) : (
          <LevelBars bars={5} active={note.phase === "recording"} />
        )}
        <Problem note={note} />
      </button>
      <Divider />
      <PillButton zone="dictate" disabled={!canDictate} onClick={onDictate}>
        <Mic className="size-[13px]" />
      </PillButton>
      <PillButton zone="openNote" onClick={onOpenNote}>
        <NotebookPen className="size-[14px]" />
      </PillButton>
    </div>
  );
};

/** The rest of the audio is being saved. */
export const NoteFinishing: FC<{ onOpenNote: () => void }> = ({
  onOpenNote,
}) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onOpenNote}
      className="flex h-full items-center gap-1.5 px-2.5 text-[11px] font-medium text-white"
    >
      <Loader2
        className="size-[10px] shrink-0 animate-spin"
        strokeWidth={2.6}
      />
      {t("noteRecording.finishing")}
    </button>
  );
};

/**
 * Three equal parts. Dictate is as wide as the small bar and in its place, so
 * a fast click on the bar always dictates.
 */
export const IdleActions: FC<{
  starting: boolean;
  onRecord: () => void;
  onDictate: MouseEventHandler;
  onNewNote: () => void;
}> = ({ starting, onRecord, onDictate, onNewNote }) => {
  const part = "w-12 hover:bg-white/15";
  return (
    <div className="flex h-full items-center">
      <PillButton
        zone="record"
        disabled={starting}
        className={cn(part, "disabled:opacity-100")}
        onClick={onRecord}
      >
        {starting ? (
          <Loader2 className="size-3 animate-spin" strokeWidth={2.6} />
        ) : (
          // A ring, so that it does not look like the sign "a note records".
          <svg viewBox="0 0 24 24" fill="none" className="size-[13px]">
            <circle
              cx="12"
              cy="12"
              r="9.5"
              stroke="currentColor"
              strokeWidth="2.4"
            />
            <circle cx="12" cy="12" r="4.6" className="fill-red-500" />
          </svg>
        )}
      </PillButton>
      <Divider />
      <PillButton
        zone="dictate"
        disabled={starting}
        className={part}
        onClick={onDictate}
      >
        <Mic className="size-[13px]" />
      </PillButton>
      <Divider />
      <PillButton
        zone="newNote"
        disabled={starting}
        className={part}
        onClick={onNewNote}
      >
        <NotebookPen className="size-[14px]" />
      </PillButton>
    </div>
  );
};
