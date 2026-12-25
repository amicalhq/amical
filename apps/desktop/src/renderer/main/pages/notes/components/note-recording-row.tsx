import type { ReactNode } from "react";
import { Loader2, Pause, Play, Square } from "lucide-react";
import { useTranslation } from "react-i18next";
import { LevelBars } from "@/components/LevelBars";
import { Button } from "@/components/ui/button";
import {
  useNoteRecording,
  type RunningNoteRecording,
} from "@/hooks/use-note-recording";
import { RecordMeetingButton } from "@/renderer/main/components/record-meeting-button";
import type { NoteTrack } from "@/services/note-recording/types";
import { api } from "@/trpc/react";
import { formatElapsed } from "@/utils/format-elapsed";

/**
 * The row under the title of a note: Record, and the controls while a
 * recording of this note runs. Its children show when none runs.
 */
export function NoteRecordingRow({
  noteId,
  children,
}: {
  noteId: string;
  children: ReactNode;
}) {
  const recording = useNoteRecording(noteId);
  if (recording) return <RecordingControls recording={recording} />;
  return (
    <>
      {children}
      <div className="ml-2">
        <RecordMeetingButton noteId={noteId} />
      </div>
    </>
  );
}

function RecordingControls({ recording }: { recording: RunningNoteRecording }) {
  const { t } = useTranslation();
  const pause = api.noteRecording.pause.useMutation();
  const resume = api.noteRecording.resume.useMutation();
  const stop = api.noteRecording.stop.useMutation();
  const { phase } = recording;
  const paused = phase === "paused";

  return (
    <div className="@container min-w-0 flex-1">
      <div className="flex h-9 items-center gap-2 rounded-[10px] bg-muted pr-1.5 pl-3 text-[13px] whitespace-nowrap">
        {phase === "recording" ? (
          <span
            role="img"
            aria-label={t("settings.notes.meeting.transcript.recording")}
            className="size-2 shrink-0 animate-pulse rounded-full bg-red-500"
          />
        ) : paused ? (
          <Pause className="size-3 shrink-0 fill-current text-warn" />
        ) : (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        )}
        {phase !== "finishing" && (
          <span role="timer" className="font-semibold tabular-nums">
            {formatElapsed(recording.elapsedMs)}
          </span>
        )}
        {phase === "recording" ? (
          <>
            {/* Each side has its meter, so the silent one can be seen. */}
            <div className="hidden min-w-0 items-center gap-3 @min-[380px]:flex">
              <Meter label={t("noteRecording.you")} track="mic" />
              <Meter label={t("noteRecording.others")} track="system" />
            </div>
            <div className="@min-[380px]:hidden">
              <Meter />
            </div>
          </>
        ) : (
          <span className="min-w-0 truncate text-muted-foreground">
            {t(`noteRecording.${phase}`)}
          </span>
        )}
        <span className="flex-1" />
        {phase !== "finishing" && (
          <>
            <Button
              variant="ghost"
              size="icon-xs"
              className="shrink-0 hover:bg-background"
              disabled={stop.isPending}
              title={t(paused ? "noteRecording.resume" : "noteRecording.pause")}
              aria-label={t(
                paused ? "noteRecording.resume" : "noteRecording.pause",
              )}
              onClick={() => (paused ? resume : pause).mutate()}
            >
              {paused ? (
                <Play className="size-3.5 fill-current" />
              ) : (
                <Pause className="size-3.5 fill-current" />
              )}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-[26px] shrink-0 gap-1.5 px-2.5 text-[13px]"
              disabled={stop.isPending}
              onClick={() => stop.mutate()}
            >
              <Square className="size-2.5 fill-current text-destructive" />
              {t("noteRecording.stop")}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function Meter({ label, track }: { label?: string; track?: NoteTrack }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      {label && <span className="truncate">{label}</span>}
      <LevelBars track={track} bars={5} />
    </span>
  );
}
