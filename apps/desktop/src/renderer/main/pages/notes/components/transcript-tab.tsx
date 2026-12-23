import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { api, trpcClient } from "@/trpc/react";
import type { NoteTranscriptSegment } from "@/db/schema";
import { clockMs } from "@/services/meeting-notes/recording-clock";
import type { MeetingNoteState } from "@/services/meeting-notes/transcript-store";
import { VIEW_POLL_MS } from "@/services/note-recording/recording-view";
import { transcriptLines, type LiveText } from "./transcript-lines";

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
  const live = useLiveText(recording);
  const lines = useMemo(
    () => transcriptLines(segments, live),
    [segments, live],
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
  // A time shows only where it changes, so rows of one minute stay calm.
  const times = useMemo(() => {
    let shown = "";
    return lines.map(({ startMs, partial }) => {
      if (partial) return "";
      const time = clock.format(clockMs(recording, startMs));
      if (time === shown) return "";
      shown = time;
      return time;
    });
  }, [lines, clock, recording.startedAtMs, pausesKey]);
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
        lines.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {capturing && recording.processing === "cloud"
              ? t("settings.notes.meeting.transcript.waitingForText")
              : t("settings.notes.meeting.transcript.notAvailable")}
          </p>
        )
      )}
      {lines.map((line, index) => (
        <SegmentRow
          key={line.key}
          time={times[index]!}
          speaker={labelled ? speakers[line.track] : null}
          text={line.text}
          partial={line.partial}
        />
      ))}
    </section>
  );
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
  } else if (state === "final" && outcome === "no_speech") {
    lines.push({
      key: "outcome",
      text: t("settings.notes.meeting.transcript.noSpeech"),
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
  partial,
}: {
  time: string;
  speaker: string | null;
  text: string;
  partial: boolean;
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
      <p
        className={cn(
          "min-w-0 flex-1 select-text break-words",
          partial && "text-muted-foreground",
        )}
      >
        {text}
      </p>
    </div>
  );
});

/**
 * The text of a cloud recording that comes while people speak, until the server
 * has sent all of it after the capture. The last text stays, because the saved
 * text can come a moment later.
 */
function useLiveText({
  id,
  processing,
  audioState,
}: Recording["recording"]): LiveText {
  const { data } = api.noteRecording.view.useQuery(undefined, {
    enabled: processing === "cloud",
    refetchInterval: ({ state }) =>
      audioState === "capturing" || state.data?.recordingId === id
        ? VIEW_POLL_MS
        : false,
    select: (view) =>
      view?.recordingId === id
        ? { segments: view.segments, partials: view.partials }
        : null,
  });
  const last = useRef<LiveText>({ segments: [], partials: [] });
  useEffect(() => {
    if (data) last.current = data;
  }, [data]);
  return data ?? last.current;
}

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
