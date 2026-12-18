import { useRef, type ReactNode } from "react";
import {
  Loader2,
  NotebookText,
  Pause,
  Play,
  Square,
  WifiOff,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { RippleWaveform } from "@/components/RippleWaveform";
import type { NoteRecordingView } from "@/services/note-recording/recording-view";
import type { NoteTrack } from "@/services/note-recording/types";

interface NoteRecordingPanelProps {
  view: NoteRecordingView;
  /** No live text for some time, while the recording runs. */
  liveTextStopped: boolean;
  busy: boolean;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onOpenNote: () => void;
}

/** Always dark, like the dictation widget. The top row moves the window. */
export function NoteRecordingPanel({
  view,
  liveTextStopped,
  busy,
  onPause,
  onResume,
  onStop,
  onOpenNote,
}: NoteRecordingPanelProps) {
  const { t } = useTranslation();
  const { phase, tracks } = view;
  // A local recording is not sent, so no text comes while it records.
  const liveText = view.processing === "cloud";
  const oneTrack = tracks.length === 1;
  const trackLabel = (track: NoteTrack) =>
    track === "system" ? t("noteRecording.others") : t("noteRecording.you");
  // One indicator for all tracks.
  const levelRef = useRef(0);
  levelRef.current = meterLevel(
    Math.max(0, ...tracks.map(({ level }) => level)),
  );
  const lines = [
    ...view.segments.map(({ transcriptSeq, track, text }) => ({
      key: `segment-${transcriptSeq}`,
      track,
      text,
      partial: false,
    })),
    ...view.partials.map(({ track, text }) => ({
      key: `partial-${track}`,
      track,
      text,
      partial: true,
    })),
  ];

  return (
    <div className="flex h-full w-full select-none flex-col overflow-hidden rounded-2xl bg-neutral-950/90 font-sans text-white ring-1 ring-inset ring-white/15">
      <div className="flex h-11 shrink-0 items-center gap-2.5 pl-3.5 pr-2 [-webkit-app-region:drag]">
        {phase === "recording" && (
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-red-500" />
        )}
        {phase === "paused" && (
          <Pause className="size-3 shrink-0 fill-current text-amber-400" />
        )}
        {(phase === "restarting" || phase === "finishing") && (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-white/60" />
        )}

        {phase !== "finishing" && (
          <span
            className={`text-[13px] font-medium tabular-nums ${phase === "recording" ? "" : "text-white/60"}`}
          >
            {formatElapsed(view.elapsedMs)}
          </span>
        )}

        {phase === "recording" ? (
          <div className="flex h-6 min-w-0 flex-1 items-center">
            <RippleWaveform levelRef={levelRef} isRecording />
          </div>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[12px] text-white/75">
            {t(`noteRecording.${phase}`)}
          </span>
        )}

        <div className="flex shrink-0 items-center [-webkit-app-region:no-drag]">
          <ControlButton
            label={t("noteRecording.openNote")}
            disabled={false}
            onClick={onOpenNote}
          >
            <NotebookText className="size-3.5" />
          </ControlButton>
          {phase !== "finishing" && (
            <>
              <ControlButton
                label={t(
                  phase === "paused"
                    ? "noteRecording.resume"
                    : "noteRecording.pause",
                )}
                disabled={busy}
                onClick={phase === "paused" ? onResume : onPause}
              >
                {phase === "paused" ? (
                  <Play className="size-3.5 fill-current" />
                ) : (
                  <Pause className="size-3.5 fill-current" />
                )}
              </ControlButton>
              <ControlButton
                label={t("noteRecording.stop")}
                disabled={busy}
                onClick={onStop}
              >
                <Square className="size-3 fill-current text-red-400" />
              </ControlButton>
            </>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col justify-end gap-1 border-t border-white/10 px-3.5 pb-3 pt-2 text-[12px] leading-[1.45] [mask-image:linear-gradient(to_bottom,transparent,black_28px)]">
        {liveText &&
          lines.length === 0 &&
          !liveTextStopped &&
          phase !== "finishing" && (
            <p className="text-white/40">{t("noteRecording.listening")}</p>
          )}
        {lines.map(({ key, track, text, partial }) => (
          <p key={key} className={partial ? "text-white/50" : "text-white/90"}>
            {!oneTrack && (
              <span className="mr-1.5 text-[11px] font-medium text-white/45">
                {trackLabel(track)}
              </span>
            )}
            {text}
          </p>
        ))}
        {liveTextStopped && phase === "recording" && (
          <p className="flex shrink-0 items-center gap-1.5 text-amber-300/90">
            <WifiOff className="size-3.5 shrink-0" />
            <span className="min-w-0">
              {view.noteCannotSync
                ? t("noteRecording.noteCannotSync")
                : t("noteRecording.noLiveText")}
            </span>
          </p>
        )}
      </div>
    </div>
  );
}

function ControlButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 items-center justify-center rounded-lg text-white/80 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40"
    >
      {children}
    </button>
  );
}

// Speech peaks are far below 1, so the waveform follows the square root.
const meterLevel = (level: number) => Math.min(1, Math.sqrt(level));

export function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}`
    : `${minutes}:${pad(seconds % 60)}`;
}
