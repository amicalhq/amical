import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { api } from "@/trpc/react";
import type { NoteSummaryState } from "@/services/meeting-notes/generation-service";
import type { MeetingNoteState } from "@/services/meeting-notes/transcript-store";
import type { NoteRecordingState } from "@/services/note-recording/recording-notices";
import { NoteNotice } from "./note-notice";
import { AppSettingsButton, SignInButton } from "./notice-actions";
import {
  hasOutcome,
  isCapturing,
  isTranscribing,
  wasOffline,
} from "./transcript-lines";

type Recording = MeetingNoteState["recordings"][number];
type Failure = NonNullable<NoteSummaryState["failed"]>;

/** Why the summary is not there, or is not complete. */
export type SummaryProblem =
  | { kind: "signed_out" }
  | { kind: "upload_refused" }
  /** The server cannot be reached; the upload or the run goes on by itself. */
  | { kind: "waiting" }
  | { kind: "failed"; failure: Failure }
  | {
      kind:
        | "no_language_model"
        | "amical_cloud_selected"
        | "local_models_unsupported";
    }
  | {
      kind: "no_speech_model" | "transcript_failed";
      recording: Recording["recording"];
    }
  | { kind: "offline" };

/** The first problem that the user can do something about, or null. */
export function summaryProblem(
  recordings: Recording[],
  uploads: NoteRecordingState["uploads"],
  summary: NoteSummaryState,
): SummaryProblem | null {
  const { view, generation, failed, producer, empty, unread } = summary;
  if (recordings.some(isCapturing)) return null;

  const uploading = recordings
    .filter(
      ({ recording }) =>
        recording.processing === "cloud" &&
        recording.audioState === "on_device",
    )
    .map(({ recording }) => uploads[recording.id]);
  const signedOut = !producer.ok && producer.reason === "signed_out";
  // A run goes on after the sign-in.
  if (
    uploading.includes("sign_in") ||
    (signedOut && (!view || generation || unread))
  )
    return { kind: "signed_out" };
  if (uploading.includes("refused")) return { kind: "upload_refused" };
  if (uploading.includes("waiting") || generation?.waiting)
    return { kind: "waiting" };

  const running = generation && generation.state !== "waiting_transcript";
  if (running || recordings.some(isTranscribing)) return null;
  const hasText = recordings.some(hasOutcome("ok"));
  // An old summary is no problem, but one without the newest recording is.
  if (!producer.ok && (view ? unread : hasText)) {
    switch (producer.reason) {
      case "no_language_model":
      case "amical_cloud_selected":
      case "local_models_unsupported":
        return { kind: producer.reason };
    }
  }
  if (failed) return { kind: "failed", failure: failed };

  const withState = (state: string) =>
    recordings.find(({ transcript }) => transcript?.state === state)?.recording;
  const waiting = withState("waiting_model");
  if (waiting) return { kind: "no_speech_model", recording: waiting };
  const failedTranscript = withState("failed");
  if (failedTranscript)
    return { kind: "transcript_failed", recording: failedTranscript };
  if (empty && recordings.some(wasOffline)) return { kind: "offline" };
  return null;
}

// The failures of a local run that have a text of their own.
const FAILURE_TEXTS = {
  model_failed: "modelFailedDescription",
  no_language_model: "noLanguageModelDescription",
} as const;

export interface SummaryActions {
  canWrite: boolean;
  write: (language: string, replacesRevision?: number) => void;
  /** None while no run is open. */
  cancel?: () => void;
  retry: (replacesRevision?: number) => void;
  busy: boolean;
}

export function SummaryProblemNotice({
  problem,
  hasSummary = false,
  actions,
  onRetry,
}: {
  problem: SummaryProblem;
  hasSummary?: boolean;
  actions: SummaryActions;
  onRetry: () => void;
}) {
  const { t, i18n } = useTranslation();
  const summary = "settings.notes.meeting.summary";
  const audioDeletedOn = useAudioDeletedOn();
  const retry = actions.canWrite && (
    <Button
      variant="outline"
      size="sm"
      disabled={actions.busy}
      onClick={onRetry}
    >
      {t("settings.notes.meeting.transcript.tryAgain")}
    </Button>
  );
  // A run that waits can keep the summary closed.
  const cancel = hasSummary && <CancelButton actions={actions} />;
  switch (problem.kind) {
    case "signed_out":
      return (
        <NoteNotice
          tone="warning"
          title={t(`${summary}.problem.signIn`)}
          description={t(`${summary}.problem.recordingSaved`)}
        >
          <SignInButton />
          {cancel}
        </NoteNotice>
      );
    case "upload_refused":
      return (
        <NoteNotice
          tone="error"
          title={t(`${summary}.problem.uploadRefused`)}
          description={t(`${summary}.problem.uploadRefusedDescription`)}
        />
      );
    case "waiting":
      return (
        <NoteNotice
          tone="waiting"
          title={t(`${summary}.problem.waiting`)}
          description={t(`${summary}.problem.recordingSaved`)}
        >
          {cancel}
        </NoteNotice>
      );
    case "failed": {
      const { code, text } = problem.failure;
      if (code === "context_overflow") {
        return (
          <NoteNotice
            tone="error"
            title={t(`${summary}.failed.contextOverflow`)}
            description={t(`${summary}.failed.contextOverflowDescription`)}
          >
            <AppSettingsButton page="languageModels" />
            {retry}
          </NoteNotice>
        );
      }
      const provider = text && "provider" in text ? text : null;
      // The server wrote it in the language that the app had then.
      const fromServer =
        text && "locale" in text && text.locale === i18n.language
          ? text.message
          : null;
      const ownText = FAILURE_TEXTS[code as keyof typeof FAILURE_TEXTS];
      return (
        <NoteNotice
          tone="error"
          title={fromServer ?? t(`${summary}.failed.default`)}
          description={
            provider
              ? t(`${summary}.failed.providerFailedDescription`, {
                  provider: provider.provider,
                  message: provider.message,
                })
              : ownText && t(`${summary}.failed.${ownText}`)
          }
        >
          {(provider || code === "no_language_model") && (
            <AppSettingsButton page="languageModels" />
          )}
          {retry}
        </NoteNotice>
      );
    }
    case "no_speech_model":
      return (
        <NoteNotice
          tone="warning"
          title={t(`${summary}.waitingSpeechModel`)}
          description={audioDeletedOn(problem.recording)}
        >
          <AppSettingsButton page="speechModels" />
        </NoteNotice>
      );
    case "no_language_model":
      return (
        <NoteNotice
          tone="warning"
          title={t(`${summary}.noLanguageModel.title`)}
        >
          <AppSettingsButton page="languageModels" />
        </NoteNotice>
      );
    case "amical_cloud_selected":
      return (
        <NoteNotice
          tone="warning"
          title={t(`${summary}.problem.otherModel`)}
          description={t(`${summary}.problem.otherModelDescription`)}
        >
          <AppSettingsButton page="selectLanguageModel" />
        </NoteNotice>
      );
    case "local_models_unsupported":
      return (
        <NoteNotice
          tone="warning"
          title={t(`${summary}.noLanguageModel.title`)}
          description={t(`${summary}.localUnsupported`)}
        >
          <AppSettingsButton page="languageModels" />
        </NoteNotice>
      );
    case "transcript_failed":
      return (
        <TranscriptFailedNotice
          recording={problem.recording}
          hasSummary={hasSummary}
        />
      );
    case "offline":
      return (
        <NoteNotice
          tone="warning"
          title={t("settings.notes.meeting.transcript.offline")}
        />
      );
  }
}

export function CancelButton({ actions }: { actions: SummaryActions }) {
  const { t } = useTranslation();
  if (!actions.cancel) return null;
  return (
    <Button variant="outline" size="sm" onClick={actions.cancel}>
      {t("settings.notes.meeting.summary.cancel")}
    </Button>
  );
}

/** When the audio of a recording goes, or undefined when it stays or is gone. */
export function useAudioDeletedOn() {
  const { t, i18n } = useTranslation();
  return ({ audioState, audioDeleteAfterMs }: Recording["recording"]) =>
    audioState === "on_device" && audioDeleteAfterMs !== null
      ? t("settings.notes.meeting.transcript.audioDeletedOn", {
          date: new Intl.DateTimeFormat(i18n.language, {
            dateStyle: "medium",
          }).format(audioDeleteAfterMs),
        })
      : undefined;
}

/** A local recording whose transcript could not be made. */
function TranscriptFailedNotice({
  recording,
  hasSummary,
}: {
  recording: Recording["recording"];
  hasSummary: boolean;
}) {
  const { t, i18n } = useTranslation();
  const time = new Intl.DateTimeFormat(i18n.language, {
    timeStyle: "short",
  }).format(recording.startedAtMs);
  const retry = <RetryTranscriptButton recording={recording} />;
  return hasSummary ? (
    <NoteNotice
      tone="warning"
      title={t("settings.notes.meeting.summary.problem.missingRecording", {
        time,
      })}
      description={t(
        "settings.notes.meeting.summary.problem.missingRecordingDescription",
      )}
    >
      {retry}
    </NoteNotice>
  ) : (
    <NoteNotice
      tone="error"
      title={t("settings.notes.meeting.transcript.failed")}
    >
      {retry}
    </NoteNotice>
  );
}

/** "Try again" on a local transcript that failed, while its audio is here. */
export function RetryTranscriptButton({
  recording,
}: {
  recording: Recording["recording"];
}) {
  const { t } = useTranslation();
  const retry = api.meetingNotes.transcript.retry.useMutation();
  if (recording.audioState !== "on_device") return null;
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={retry.isPending}
      onClick={() => retry.mutate({ recordingId: recording.id })}
    >
      {t("settings.notes.meeting.transcript.tryAgain")}
    </Button>
  );
}
