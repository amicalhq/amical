import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Pause, WifiOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  useLiveTextProblem,
  useNoteRecording,
} from "@/hooks/use-note-recording";
import { cn } from "@/lib/utils";
import { api, trpcClient } from "@/trpc/react";
import type { NoteTranscriptSegment } from "@/db/schema";
import {
  clockMs,
  type RecordingClock,
} from "@/services/meeting-notes/recording-clock";
import type { NoteRecordingTranscript as Recording } from "@/services/meeting-notes/transcript-store";
import { VIEW_POLL_MS } from "@/services/note-recording/recording-view";
import { formatDuration } from "@/utils/format-elapsed";
import { NoteNotice } from "./note-notice";
import { AppSettingsButton } from "./notice-actions";
import { RetryTranscriptButton, useAudioDeletedOn } from "./summary-problem";
import { TabPlaceholder } from "./tab-placeholder";
import {
  isCapturing,
  transcriptLines,
  wasNotTranscribed,
  type LiveText,
  type TranscriptLine,
} from "./transcript-lines";

const PAGE_SIZE = 500;

/** The recordings of a note in order, each with its text. */
export function TranscriptTab({ recordings }: { recordings: Recording[] }) {
  const rootRef = useRef<HTMLDivElement>(null);
  useFollowEnd(rootRef, recordings.some(isCapturing));
  return (
    <div ref={rootRef} className="space-y-6 px-4 pt-2 pb-8">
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

/** The time of each line. It shows only where it changes, so rows of one minute stay calm. */
function lineTimes(
  lines: TranscriptLine[],
  clock: Intl.DateTimeFormat,
  recording: RecordingClock,
): string[] {
  let shown = "";
  return lines.map(({ startMs, partial }) => {
    if (partial) return "";
    const time = clock.format(clockMs(recording, startMs));
    if (time === shown) return "";
    shown = time;
    return time;
  });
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
  const capturing = isCapturing(item);
  const { textGaps } = recording;
  const clock = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        hour: "numeric",
        minute: "2-digit",
      }),
    [i18n.language],
  );
  // The pauses are a new array in each state; their content changes rarely.
  const { startedAtMs, pauses } = recording;
  const recordingClock = JSON.stringify({ startedAtMs, pauses });
  const times = useMemo(
    () => lineTimes(lines, clock, JSON.parse(recordingClock) as RecordingClock),
    [lines, clock, recordingClock],
  );
  const notTranscribed = lines.length === 0 && wasNotTranscribed(item);
  // The lines, and the parts without text at their places.
  const rows = [
    ...lines.map((line, index) => ({
      atMs: line.startMs,
      line,
      time: times[index]!,
    })),
    ...textGaps.map(({ fromMs, toMs }) => ({
      atMs: fromMs,
      lengthMs: toMs - fromMs,
    })),
  ].sort((a, b) => a.atMs - b.atMs);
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
        {capturing && <CapturePhase />}
      </header>

      {recording.processing === "local" ? (
        // Its transcript is made on this device, after capture.
        capturing ? (
          <TabPlaceholder
            title={t("settings.notes.meeting.transcript.onThisComputer")}
            description={t("settings.notes.meeting.transcript.comesAfterStop")}
          />
        ) : (
          <LocalTranscriptState item={item} />
        )
      ) : (
        rows.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {capturing
              ? t("settings.notes.meeting.transcript.waitingForText")
              : t("settings.notes.meeting.transcript.notAvailable")}
          </p>
        )
      )}
      {notTranscribed ? (
        <NoteNotice
          tone="warning"
          title={t("settings.notes.meeting.transcript.notTranscribed")}
        />
      ) : (
        rows.map((row) =>
          "line" in row ? (
            <SegmentRow
              key={row.line.key}
              time={row.time}
              speaker={labelled ? speakers[row.line.track] : null}
              text={row.line.text}
              partial={row.line.partial}
            />
          ) : (
            <p
              key={`gap-${row.atMs}`}
              className="text-sm text-muted-foreground italic"
            >
              {t("settings.notes.meeting.transcript.gap", {
                duration: formatDuration(row.lengthMs, i18n.language),
              })}
            </p>
          ),
        )
      )}
      {capturing && <LiveTextLost />}
    </section>
  );
}

/** The recording runs, or the user paused it. */
function CapturePhase() {
  const { t } = useTranslation();
  const paused = useNoteRecording()?.phase === "paused";
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {paused ? (
        <Pause className="size-2.5 fill-current text-warning" />
      ) : (
        <span className="size-1.5 animate-pulse rounded-full bg-destructive" />
      )}
      {t(
        paused
          ? "noteRecording.paused"
          : "settings.notes.meeting.transcript.recording",
      )}
    </span>
  );
}

/** Says that the text stopped, not the recording. */
function LiveTextLost() {
  const { t } = useTranslation();
  const problem = useLiveTextProblem(useNoteRecording());
  if (!problem) return null;
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <WifiOff className="size-3.5 shrink-0" aria-hidden />
      {t(`noteRecording.${problem}`)}
    </p>
  );
}

/**
 * Keeps the end of the page in view while text comes, if it is in view. A tab
 * that opens during a recording starts there.
 */
function useFollowEnd(ref: RefObject<HTMLElement | null>, active: boolean) {
  const opened = useRef(active);
  useEffect(() => {
    const content = ref.current;
    const page = content?.closest<HTMLElement>("[data-page-scroll]");
    if (!active || !content || !page) return;
    const isAtEnd = () =>
      page.scrollHeight - page.scrollTop - page.clientHeight < 24;
    // Another recording can start while the user reads the one before.
    let atEnd = opened.current || isAtEnd();
    opened.current = false;
    const onScroll = () => {
      atEnd = isAtEnd();
    };
    const observer = new ResizeObserver(() => {
      if (atEnd) page.scrollTop = page.scrollHeight;
    });
    page.addEventListener("scroll", onScroll);
    observer.observe(content);
    return () => {
      page.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [ref, active]);
}

/** Where the transcript of a local recording is, when that needs a line. */
function LocalTranscriptState({ item }: { item: Recording }) {
  const { t } = useTranslation();
  const audioDeletedOn = useAudioDeletedOn();
  const { recording } = item;
  // No transcript row yet = no state.
  const transcript: Partial<NonNullable<Recording["transcript"]>> =
    item.transcript ?? {};
  const { state, outcome, errorCode, progress, dictationSlow } = transcript;

  // A run that ends moves the date, so it shows only while no run goes on.
  const waiting = state !== "final" && state !== "running";
  const keptUntil = waiting ? audioDeletedOn(recording) : undefined;
  if (state === "waiting_model") {
    return (
      <NoteNotice
        tone="warning"
        title={t("settings.notes.meeting.transcript.waitingModel")}
        description={keptUntil}
      >
        <AppSettingsButton page="speechModels" />
      </NoteNotice>
    );
  }
  if (state === "failed") {
    return (
      <NoteNotice
        tone="error"
        title={
          errorCode === "audio_missing"
            ? t("settings.notes.meeting.transcript.audioMissing")
            : t("settings.notes.meeting.transcript.failed")
        }
        description={keptUntil}
      >
        <RetryTranscriptButton recording={recording} />
      </NoteNotice>
    );
  }

  const lines: string[] = [];
  if (state === "running") {
    const percent = Math.floor((progress ?? 0) * 100);
    lines.push(t("settings.notes.meeting.transcript.making", { percent }));
    if (dictationSlow)
      lines.push(t("settings.notes.meeting.transcript.dictationSlow"));
  } else if (state === "final" && outcome === "no_speech") {
    lines.push(t("settings.notes.meeting.transcript.noSpeech"));
  } else if (state === undefined) {
    lines.push(t("settings.notes.meeting.transcript.notAvailable"));
  }
  if (keptUntil) lines.push(keptUntil);
  return lines.map((text) => (
    <p key={text} className="text-sm text-muted-foreground">
      {text}
    </p>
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
  const [last, setLast] = useState<LiveText>({ segments: [], partials: [] });
  if (data && data !== last) setLast(data);
  return data ?? last;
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
