import { clockMs, type RecordingClock } from "./recording-clock";
import type {
  NoteRecordingTranscript,
  NoteTranscriptStore,
} from "./transcript-store";

const SEGMENT_PAGE = 500;

/** A transcript as a language model reads it: each line with time and speaker. */
export function readTranscriptLines(
  transcripts: Pick<NoteTranscriptStore, "segments">,
  recording: NoteRecordingTranscript["recording"],
  rev: number,
): { startMs: number; text: string }[] {
  // One track can hold several voices, so its lines have no speaker.
  const labelled = recording.tracks.length > 1;
  const lines: ReturnType<typeof readTranscriptLines> = [];
  for (let afterSeq = 0; ; ) {
    const page = transcripts.segments(recording.id, rev, {
      afterSeq,
      limit: SEGMENT_PAGE,
    });
    for (const { track, startMs, text } of page) {
      const speaker = track === "mic" ? "You" : "Others";
      lines.push({
        startMs,
        text: `[${clock(recording, startMs)}] ${labelled ? `${speaker}: ` : ""}${text.trim()}`,
      });
    }
    if (page.length < SEGMENT_PAGE) return lines;
    afterSeq = page.at(-1)!.seq;
  }
}

/** The time of day of a place on the recording timeline, as "10:14". */
function clock(recording: RecordingClock, positionMs: number): string {
  const time = new Date(clockMs(recording, positionMs));
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(time.getHours())}:${two(time.getMinutes())}`;
}
