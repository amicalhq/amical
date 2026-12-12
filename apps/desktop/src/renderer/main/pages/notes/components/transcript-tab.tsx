import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { trpcClient } from "@/trpc/react";
import type { NoteTranscriptSegment } from "@/db/schema";
import type { MeetingNoteState } from "@/services/meeting-notes/transcript-store";

type Recording = MeetingNoteState["recordings"][number];

const PAGE_SIZE = 500;

/** The recordings of a note in order, each with its text. */
export function TranscriptTab({ recordings }: { recordings: Recording[] }) {
  return (
    <div className="space-y-6 px-4 pt-2 pb-8">
      {recordings.map((item) => (
        // Another transcript of the recording starts with no text.
        <RecordingTranscript
          key={`${item.recording.id}:${item.transcript?.rev}`}
          item={item}
        />
      ))}
    </div>
  );
}

function RecordingTranscript({ item }: { item: Recording }) {
  const { t, i18n } = useTranslation();
  const { recording, transcript } = item;
  const segments = useTranscriptSegments(
    recording.id,
    transcript?.rev ?? null,
    transcript?.lastSeq ?? 0,
  );
  const rows = useMemo(
    () =>
      [...segments].sort(
        (a, b) =>
          a.startMs - b.startMs ||
          Number(a.track === "system") - Number(b.track === "system"),
      ),
    [segments],
  );
  // One track can hold several voices, so it gets no speaker label.
  const labelled = recording.tracks.length > 1;
  const capturing = recording.audioState === "capturing";
  const clock = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        hour: "numeric",
        minute: "2-digit",
      }),
    [i18n.language],
  );
  const speakers = {
    mic: t("noteRecording.you"),
    system: t("noteRecording.others"),
  };

  return (
    <section className="space-y-3">
      <header className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">
          {new Intl.DateTimeFormat(i18n.language, {
            dateStyle: "medium",
            timeStyle: "short",
          }).format(recording.startedAtMs)}
          {recording.durationMs !== null &&
            ` · ${formatDuration(recording.durationMs, i18n.language)}`}
        </span>
        {capturing && (
          <span className="flex shrink-0 items-center gap-1.5">
            <span className="size-1.5 animate-pulse rounded-full bg-red-500" />
            {t("settings.notes.meeting.transcript.recording")}
          </span>
        )}
      </header>

      {rows.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {capturing && recording.processing === "cloud"
            ? t("settings.notes.meeting.transcript.waitingForText")
            : t("settings.notes.meeting.transcript.notAvailable")}
        </p>
      )}
      {rows.map((segment, index) => {
        const time = clock.format(recording.startedAtMs + segment.startMs);
        const previous = rows[index - 1];
        // A time shows only where it changes, so rows of one minute stay calm.
        const sameTime =
          previous !== undefined &&
          clock.format(recording.startedAtMs + previous.startMs) === time;
        return (
          <SegmentRow
            key={segment.seq}
            time={sameTime ? "" : time}
            speaker={labelled ? speakers[segment.track] : null}
            text={segment.text}
          />
        );
      })}
    </section>
  );
}

// A long meeting has thousands of rows; more text renders only the new ones.
const SegmentRow = memo(function SegmentRow({
  time,
  speaker,
  text,
}: {
  time: string;
  speaker: string | null;
  text: string;
}) {
  return (
    <div className="flex gap-3 text-sm leading-relaxed">
      <span className="w-16 shrink-0 pt-0.5 text-xs tabular-nums text-muted-foreground">
        {time}
      </span>
      {speaker !== null && (
        <span
          className="w-14 shrink-0 truncate pt-0.5 text-xs font-medium text-muted-foreground"
          title={speaker}
        >
          {speaker}
        </span>
      )}
      <p className="min-w-0 flex-1 select-text break-words">{text}</p>
    </div>
  );
});

/**
 * The segments of one transcript. Each time the transcript grows, reads only
 * what comes after the text that it has.
 */
function useTranscriptSegments(
  recordingId: string,
  rev: number | null,
  lastSeq: number,
): NoteTranscriptSegment[] {
  const [segments, setSegments] = useState<NoteTranscriptSegment[]>([]);
  const loadedSeq = useRef(0);

  useEffect(() => {
    if (rev === null) return;
    let cancelled = false;
    const load = async () => {
      const added: NoteTranscriptSegment[] = [];
      let afterSeq = loadedSeq.current;
      while (afterSeq < lastSeq) {
        const page = await trpcClient.meetingNotes.transcript.segments.query({
          recordingId,
          rev,
          afterSeq,
          limit: PAGE_SIZE,
        });
        if (cancelled) return;
        if (page.length === 0) break;
        added.push(...page);
        afterSeq = page[page.length - 1]!.seq;
      }
      if (added.length === 0) return;
      loadedSeq.current = afterSeq;
      setSegments((before) => [...before, ...added]);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [recordingId, rev, lastSeq]);

  return segments;
}

function formatDuration(ms: number, locale: string): string {
  const minutes = Math.round(ms / 60_000);
  const [value, unit] =
    minutes > 0 ? [minutes, "minute"] : [Math.round(ms / 1000), "second"];
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    unitDisplay: "short",
  }).format(value);
}
