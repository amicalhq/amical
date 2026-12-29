import { useLayoutEffect, useRef } from "react";
import { RippleWaveform } from "@/components/RippleWaveform";
import type { NoteTrack } from "@/services/note-recording/types";
import type { NoteRecordingView } from "@/services/note-recording/recording-view";
import { api } from "@/trpc/react";

/**
 * Thin bars for the sound of the note recording that runs: of one track, or of
 * the louder one. It reads the levels itself, so that only the bars render
 * many times a second. The parent polls the view.
 */
export function LevelBars({
  track,
  bars,
  active = true,
}: {
  track?: NoteTrack;
  bars: number;
  /** False while nothing is recorded: the bars are dots. */
  active?: boolean;
}) {
  const { data: level = 0 } = api.noteRecording.view.useQuery(undefined, {
    select: (view: NoteRecordingView | null) =>
      Math.max(
        0,
        ...(view?.tracks ?? [])
          .filter((item) => !track || item.track === track)
          .map((item) => item.level),
      ),
  });
  const levelRef = useRef(0);
  useLayoutEffect(() => {
    // Speech peaks are far below 1, so the waveform follows the square root.
    levelRef.current = Math.min(1, Math.sqrt(level));
  }, [level]);
  return (
    <span
      className={active ? "flex h-3 shrink-0" : "flex h-3 shrink-0 opacity-60"}
    >
      <RippleWaveform
        levelRef={levelRef}
        isRecording={active}
        bars={bars}
        small
      />
    </span>
  );
}
