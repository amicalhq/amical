import { clockMs, type RecordingClock } from "./recording-clock";
import type {
  NoteRecordingTranscript,
  NoteTranscriptStore,
} from "./transcript-store";

const SEGMENT_PAGE = 500;

/**
 * A transcript as a language model reads it: each line with time and speaker,
 * in the order of time. The store of a local transcript has some minutes of
 * one track, then the same minutes of the other.
 */
export function readTranscriptLines(
  transcripts: Pick<NoteTranscriptStore, "segments">,
  recording: NoteRecordingTranscript["recording"],
  rev: number,
): string[] {
  // One track can hold several voices, so its lines have no speaker.
  const labelled = recording.tracks.length > 1;
  const segments: ReturnType<NoteTranscriptStore["segments"]> = [];
  for (let afterSeq = 0; ; ) {
    const page = transcripts.segments(recording.id, rev, {
      afterSeq,
      limit: SEGMENT_PAGE,
    });
    segments.push(...page);
    if (page.length < SEGMENT_PAGE) break;
    afterSeq = page.at(-1)!.seq;
  }
  return segments
    .sort((a, b) => a.startMs - b.startMs)
    .map(({ track, startMs, text }) => {
      const speaker = track === "mic" ? "You" : "Others";
      return `[${clock(recording, startMs)}] ${labelled ? `${speaker}: ` : ""}${text.trim()}`;
    });
}

/** The time of day of a place on the recording timeline, as "10:14". */
function clock(recording: RecordingClock, positionMs: number): string {
  const time = new Date(clockMs(recording, positionMs));
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(time.getHours())}:${two(time.getMinutes())}`;
}
