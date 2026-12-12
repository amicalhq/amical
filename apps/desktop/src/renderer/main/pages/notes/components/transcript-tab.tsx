import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { api, trpcClient } from "@/trpc/react";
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
  // The transcript of a local recording is made on this device, after capture.
  const local = recording.processing === "local" && !capturing;
  const clock = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        hour: "numeric",
        minute: "2-digit",
      }),
    [i18n.language],
  );
  // The pauses are a new array in each state; their content changes rarely.
  const pausesKey = JSON.stringify(recording.pauses);
  const times = useMemo(
    () => rows.map(({ startMs }) => clock.format(clockMs(recording, startMs))),
    [rows, clock, recording.startedAtMs, pausesKey],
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

      {local ? (
        <LocalTranscriptState item={item} />
      ) : (
        rows.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {capturing && recording.processing === "cloud"
              ? t("settings.notes.meeting.transcript.waitingForText")
              : t("settings.notes.meeting.transcript.notAvailable")}
          </p>
        )
      )}
      {rows.map((segment, index) => {
        const time = times[index]!;
        // A time shows only where it changes, so rows of one minute stay calm.
        const sameTime = index > 0 && times[index - 1] === time;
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

/** The time of day of a place on the recording timeline. */
function clockMs(
  { startedAtMs, pauses }: Recording["recording"],
  positionMs: number,
): number {
  // A pause is not on the timeline, so what comes after it was later.
  const pausedMs = pauses
    .filter(({ atMs }) => atMs <= positionMs)
    .reduce((sum, pause) => sum + pause.pausedMs, 0);
  return startedAtMs + positionMs + pausedMs;
}

/** Where the transcript of a local recording is, when that needs a line. */
function LocalTranscriptState({ item }: { item: Recording }) {
  const { t, i18n } = useTranslation();
  const retry = api.meetingNotes.transcript.retry.useMutation();
  const { recording } = item;
  // No transcript row yet = no state.
  const transcript: Partial<NonNullable<Recording["transcript"]>> =
    item.transcript ?? {};
  const { state, outcome, errorCode, progress, dictationSlow } = transcript;
  const onDevice = recording.audioState === "on_device";

  const lines: { key: string; text: string; action?: React.ReactNode }[] = [];
  if (state === "running") {
    const percent = Math.floor((progress ?? 0) * 100);
    lines.push({
      key: "making",
      text: t("settings.notes.meeting.transcript.making", { percent }),
    });
    if (dictationSlow) {
      lines.push({
        key: "slow",
        text: t("settings.notes.meeting.transcript.dictationSlow"),
      });
    }
  } else if (state === "waiting_model") {
    lines.push({
      key: "model",
      text: t("settings.notes.meeting.transcript.waitingModel"),
      action: (
        <Link to="/settings/ai-models" search={{ tab: "speech" }}>
          <Button variant="outline" size="sm">
            {t("settings.notes.meeting.transcript.speechSettings")}
          </Button>
        </Link>
      ),
    });
  } else if (state === "failed") {
    lines.push({
      key: "failed",
      text:
        errorCode === "audio_missing"
          ? t("settings.notes.meeting.transcript.audioMissing")
          : t("settings.notes.meeting.transcript.failed"),
      action: onDevice && (
        <Button
          variant="outline"
          size="sm"
          disabled={retry.isPending}
          onClick={() => retry.mutate({ recordingId: recording.id })}
        >
          {t("settings.notes.meeting.transcript.tryAgain")}
        </Button>
      ),
    });
  } else if (state === "final" && outcome !== "ok") {
    lines.push({
      key: "outcome",
      text:
        outcome === "no_speech"
          ? t("settings.notes.meeting.transcript.noSpeech")
          : t("settings.notes.meeting.transcript.tooShort"),
    });
  } else if (state === undefined) {
    lines.push({
      key: "none",
      text: t("settings.notes.meeting.transcript.notAvailable"),
    });
  }
  // A run that ends moves the date, so it shows only while no run goes on.
  const waiting = state !== "final" && state !== "running";
  if (waiting && onDevice && recording.audioDeleteAfterMs !== null) {
    const date = new Intl.DateTimeFormat(i18n.language, {
      dateStyle: "medium",
    }).format(recording.audioDeleteAfterMs);
    lines.push({
      key: "audio",
      text: t("settings.notes.meeting.transcript.audioDeletedOn", { date }),
    });
  }

  return lines.map(({ key, text, action }) => (
    <div
      key={key}
      className="flex min-w-0 items-center gap-3 text-sm text-muted-foreground"
    >
      <p className="min-w-0">{text}</p>
      {action}
    </div>
  ));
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
