import type { NoteTranscriptSegment } from "@/db/schema";
import type { NoteRecordingTranscript } from "@/services/meeting-notes/transcript-store";
import type { NoteRecordingView } from "@/services/note-recording/recording-view";
import type { NoteTrack } from "@/services/note-recording/types";

export type SavedSegment = Pick<
  NoteTranscriptSegment,
  "seq" | "track" | "startMs" | "text"
>;
export type LiveText = Pick<NoteRecordingView, "segments" | "partials">;

export interface TranscriptLine {
  key: string;
  track: NoteTrack;
  startMs: number;
  text: string;
  /** Still changes while the person speaks. */
  partial: boolean;
}

export const isCapturing = ({ recording }: NoteRecordingTranscript) =>
  recording.audioState === "capturing";

/** This device makes the transcript of the recording now, or next. */
export const isTranscribing = ({
  recording,
  transcript,
}: NoteRecordingTranscript) =>
  recording.processing === "local" &&
  recording.audioState === "on_device" &&
  (transcript === null || transcript.state === "running");

/** The transcript is final, with this outcome. */
export const hasOutcome =
  (outcome: string) =>
  ({ transcript }: NoteRecordingTranscript) =>
    transcript?.state === "final" && transcript.outcome === outcome;

/** No audio of this recording got text: it never had a live connection. */
export function wasNotTranscribed({
  recording,
}: Pick<NoteRecordingTranscript, "recording">): boolean {
  const { textGaps, durationMs } = recording;
  return (
    durationMs !== null &&
    textGaps.some(({ fromMs, toMs }) => fromMs === 0 && toMs >= durationMs)
  );
}

/**
 * The lines of one recording in time order. The saved text and the live text
 * do not arrive together, so a line that is finished can be in one, in both or
 * still a partial in the other. It shows once.
 */
export function transcriptLines(
  saved: SavedSegment[],
  live: LiveText,
): TranscriptLine[] {
  const lastSeq = saved.at(-1)?.seq ?? 0;
  const finished = [
    ...saved,
    ...live.segments
      .filter(({ transcriptSeq }) => transcriptSeq > lastSeq)
      .map((segment) => ({ ...segment, seq: segment.transcriptSeq })),
  ].map(({ seq, track, startMs, text }) => ({
    key: `${seq}`,
    track,
    startMs,
    text,
    partial: false,
  }));
  const partials = live.partials
    .filter(
      ({ track, startMs }) =>
        !saved.some((s) => s.track === track && s.startMs >= startMs),
    )
    .map((partial) => ({
      ...partial,
      key: `partial-${partial.track}`,
      partial: true,
    }));
  return [...finished, ...partials].sort(
    (a, b) =>
      a.startMs - b.startMs ||
      Number(a.track === "system") - Number(b.track === "system"),
  );
}
