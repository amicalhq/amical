import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  Copy,
  Languages,
  MoreHorizontal,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api } from "@/trpc/react";
import { supportedLocales } from "@/i18n/shared";
import type { NoteSummaryState } from "@/services/meeting-notes/generation-service";
import { clockMs } from "@/services/meeting-notes/recording-clock";
import { AUTO_LANGUAGE } from "@/services/meeting-notes/summary-prompt";
import type { MeetingNoteState } from "@/services/meeting-notes/transcript-store";
import { NoteEditor } from "./note-editor";
import { ProgressCard } from "./progress-card";

type Recording = MeetingNoteState["recordings"][number];
type Generation = NonNullable<NoteSummaryState["generation"]>;

// The run failures that have a text of their own.
const FAILURE_TEXTS = {
  context_overflow: "contextOverflow",
  model_failed: "modelFailed",
  provider_failed: "providerFailed",
  no_language_model: "noLanguageModel",
} as const;

type SummaryTabProps = {
  noteId: string;
  /** The title that the note page shows now. */
  noteTitle: string;
  recordings: Recording[];
  summary: NoteSummaryState;
};

/** The summary of a meeting note, or where the work on it is. */
export function SummaryTab(props: SummaryTabProps) {
  const { t } = useTranslation();
  const { noteId, summary } = props;
  const onError = (error: { message: string }) =>
    toast.error(
      t("settings.notes.meeting.summary.actionFailed", {
        message: error.message,
      }),
    );
  const request = api.meetingNotes.requestGeneration.useMutation({ onError });
  const cancel = api.meetingNotes.cancel.useMutation({ onError });
  const retry = api.meetingNotes.retry.useMutation({ onError });

  const { producer, generation, failed } = summary;
  const actions: SummaryActions = {
    // A summary can be written, also when only a short transcript is there.
    canWrite: producer.ok || producer.reason === "no_transcript",
    write: (trigger, language, confirmed) =>
      request.mutate({ noteId, trigger, language, confirmed }),
    cancel: generation
      ? () => cancel.mutate({ generationId: generation.id })
      : undefined,
    retry: failed ? () => retry.mutate({ generationId: failed.id }) : undefined,
    busy: request.isPending || retry.isPending,
  };
  return summary.view ? (
    <SummaryView {...props} view={summary.view} actions={actions} />
  ) : (
    <SummaryPlaceholder {...props} actions={actions} />
  );
}

interface SummaryActions {
  canWrite: boolean;
  write: (
    trigger: "regenerate" | "language",
    language: string,
    confirmed?: boolean,
  ) => void;
  cancel?: () => void;
  retry?: () => void;
  busy: boolean;
}

/** The text of the step that a run is at. */
function useRunTitle() {
  const { t } = useTranslation();
  return ({ state, progress }: Generation) =>
    state === "waiting_transcript"
      ? t("settings.notes.meeting.summary.progress.waitingTranscript")
      : progress && progress.parts > 1
        ? t("settings.notes.meeting.summary.progress.writingPart", progress)
        : t("settings.notes.meeting.summary.progress.writing");
}

function useFailureText() {
  const { t } = useTranslation();
  return (errorCode: string | null) =>
    t(
      `settings.notes.meeting.summary.failed.${
        FAILURE_TEXTS[errorCode as keyof typeof FAILURE_TEXTS] ?? "default"
      }`,
    );
}

function SummaryView({
  noteId,
  noteTitle,
  summary,
  view,
  actions,
}: SummaryTabProps & {
  view: NonNullable<NoteSummaryState["view"]>;
  actions: SummaryActions;
}) {
  const { t } = useTranslation();
  const runTitle = useRunTitle();
  const failureText = useFailureText();
  const { generation, failed, update, suggestedTitle } = summary;
  // What waits for "Replace your edits?".
  const [replacing, setReplacing] = useState<(() => void) | null>(null);
  const applyUpdate = api.meetingNotes.applyUpdate.useMutation();
  const dismissUpdate = api.meetingNotes.dismissUpdate.useMutation();
  const deleteView = api.meetingNotes.deleteView.useMutation();
  const applyTitle = api.meetingNotes.useSuggestedTitle.useMutation();

  // The run writes over the text, so the text is closed while it goes on.
  const locked =
    generation?.trigger === "regenerate" || generation?.trigger === "language";
  // With edits, the user says first that the new text can replace them.
  const replace = (action: (confirmed: boolean) => void) => {
    if (view.edited) setReplacing(() => () => action(true));
    else action(false);
  };
  const copy = async () => {
    const body = window.electronAPI.noteViews.loadBody(view.id);
    if (body.status !== "ready") return;
    await navigator.clipboard.writeText(body.markdown);
    toast.success(t("settings.notes.meeting.summary.copied"));
  };
  const canRewrite = actions.canWrite && !generation && !view.readOnly;
  const title =
    suggestedTitle &&
    suggestedTitle.forTitle === noteTitle &&
    suggestedTitle.title !== noteTitle
      ? suggestedTitle.title
      : null;

  return (
    <div className="pb-8">
      <div className="space-y-2 px-4 pt-2">
        {generation && (
          <Banner
            text={
              locked
                ? `${runTitle(generation)} ${t("settings.notes.meeting.summary.locked")}`
                : runTitle(generation)
            }
            busy
          >
            <Button variant="outline" size="sm" onClick={actions.cancel}>
              {t("settings.notes.meeting.summary.cancel")}
            </Button>
          </Banner>
        )}
        {!generation && failed && (
          <Banner text={failureText(failed.code)} alert>
            <RetryButton actions={actions} />
          </Banner>
        )}
        {update && (
          <Banner text={t("settings.notes.meeting.summary.update.text")}>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                replace(() => applyUpdate.mutate({ generationId: update.id }))
              }
            >
              {t("settings.notes.meeting.summary.update.apply")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => dismissUpdate.mutate({ generationId: update.id })}
            >
              {t("settings.notes.meeting.summary.update.dismiss")}
            </Button>
          </Banner>
        )}
        {title !== null && (
          <Banner
            text={t("settings.notes.meeting.summary.title.text", { title })}
          >
            <Button
              variant="outline"
              size="sm"
              disabled={applyTitle.isPending}
              onClick={() => applyTitle.mutate({ noteId })}
            >
              {t("settings.notes.meeting.summary.title.use")}
            </Button>
          </Banner>
        )}
        <div className="flex items-center justify-end gap-1">
          <Button variant="ghost" size="sm" onClick={() => void copy()}>
            <Copy className="h-4 w-4" />
            {t("settings.notes.meeting.summary.copy")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                aria-label={t("settings.notes.meeting.summary.menu")}
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canRewrite && (
                <>
                  <DropdownMenuItem
                    className="gap-2"
                    onSelect={() =>
                      replace((confirmed) =>
                        actions.write("regenerate", view.language, confirmed),
                      )
                    }
                  >
                    <RefreshCw className="h-4 w-4" />
                    {t("settings.notes.meeting.summary.regenerate")}
                  </DropdownMenuItem>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger className="gap-2">
                      <Languages className="h-4 w-4" />
                      {t("settings.notes.meeting.summary.language")}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      <DropdownMenuRadioGroup
                        value={view.language}
                        onValueChange={(language) =>
                          replace((confirmed) =>
                            actions.write("language", language, confirmed),
                          )
                        }
                      >
                        <DropdownMenuRadioItem value={AUTO_LANGUAGE}>
                          {t("settings.notes.meeting.summary.languageAuto")}
                        </DropdownMenuRadioItem>
                        {/* A summary can be in each language of the app. */}
                        {supportedLocales.map((code) => (
                          <DropdownMenuRadioItem key={code} value={code}>
                            {t(`settings.preferences.language.options.${code}`)}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </>
              )}
              <DropdownMenuItem
                className="gap-2"
                variant="destructive"
                onSelect={() => deleteView.mutate({ noteId })}
              >
                <Trash2 className="h-4 w-4 text-destructive" />
                {t("settings.notes.meeting.summary.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <NoteEditor
        noteId={noteId}
        source={{ api: window.electronAPI.noteViews, id: view.id }}
        readOnly={locked}
      />
      <AlertDialog
        open={replacing !== null}
        onOpenChange={(open) => !open && setReplacing(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.notes.meeting.summary.replace.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.notes.meeting.summary.replace.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t("settings.notes.meeting.summary.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => replacing?.()}>
              {t("settings.notes.meeting.summary.replace.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** "Try again" on a run that failed, where a summary can be written. */
function RetryButton({ actions }: { actions: SummaryActions }) {
  const { t } = useTranslation();
  if (!actions.canWrite) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={actions.busy}
      onClick={actions.retry}
    >
      {t("settings.notes.meeting.transcript.tryAgain")}
    </Button>
  );
}

/** One line over the summary, with its actions. */
function Banner({
  text,
  busy,
  alert,
  children,
}: {
  text: string;
  /** Work goes on. */
  busy?: boolean;
  alert?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      role={alert ? "alert" : "status"}
      className="flex min-w-0 items-center gap-2 rounded-lg border px-3 py-2"
    >
      {busy && (
        <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-foreground" />
      )}
      <p className="min-w-0 flex-1 text-sm text-muted-foreground">{text}</p>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </div>
  );
}

/** What shows in place of a summary that is not there. */
function SummaryPlaceholder({
  recordings,
  summary,
  actions,
}: SummaryTabProps & { actions: SummaryActions }) {
  const { t, i18n } = useTranslation();
  const runTitle = useRunTitle();
  const failureText = useFailureText();
  const stop = api.noteRecording.stop.useMutation();
  const { generation, failed, producer } = summary;

  const capturing = recordings.some(
    ({ recording }) => recording.audioState === "capturing",
  );
  const state = (item: Recording) => item.transcript?.state;
  // A local recording whose transcript this device makes now, or next.
  const transcribing = recordings.find(
    (item) =>
      item.recording.processing === "local" &&
      item.recording.audioState === "on_device" &&
      (item.transcript === null || state(item) === "running"),
  );
  const waitingModel = recordings.find(
    (item) => state(item) === "waiting_model",
  );
  const outcome = (value: string) =>
    recordings.some(
      (item) => state(item) === "final" && item.transcript?.outcome === value,
    );
  const writeButton = actions.canWrite && (
    <Button
      variant="outline"
      size="sm"
      disabled={actions.busy}
      onClick={() => actions.write("regenerate", AUTO_LANGUAGE)}
    >
      {t("settings.notes.meeting.summary.write")}
    </Button>
  );

  if (generation && generation.state !== "waiting_transcript") {
    return (
      <ProgressCard
        step="summary"
        title={runTitle(generation)}
        startedAtMs={generation.startedAtMs}
        onCancel={actions.cancel}
      />
    );
  }
  if (capturing) {
    return (
      <Placeholder
        title={t("settings.notes.meeting.summary.recording.title")}
        description={t("settings.notes.meeting.summary.recording.description")}
      >
        <Button
          variant="outline"
          size="sm"
          disabled={stop.isPending}
          onClick={() => stop.mutate()}
        >
          {t("noteRecording.stop")}
        </Button>
      </Placeholder>
    );
  }
  if (transcribing) {
    const { recording, transcript } = transcribing;
    const percent = Math.floor((transcript?.progress ?? 0) * 100);
    return (
      <ProgressCard
        step="transcript"
        title={t("settings.notes.meeting.transcript.making", { percent })}
        // Without a run: since the capture of the recording ended.
        startedAtMs={
          generation?.startedAtMs ??
          clockMs(recording, recording.durationMs ?? 0)
        }
        onCancel={actions.cancel}
      />
    );
  }
  if (failed) {
    return (
      <Placeholder title={failureText(failed.code)} alert>
        <RetryButton actions={actions} />
      </Placeholder>
    );
  }
  if (waitingModel) {
    const { audioDeleteAfterMs } = waitingModel.recording;
    const date =
      audioDeleteAfterMs !== null &&
      new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" }).format(
        audioDeleteAfterMs,
      );
    return (
      <Placeholder
        title={t("settings.notes.meeting.summary.waitingSpeechModel")}
        description={
          date
            ? t("settings.notes.meeting.transcript.audioDeletedOn", { date })
            : undefined
        }
      >
        <Link to="/settings/ai-models" search={{ tab: "speech" }}>
          <Button variant="outline" size="sm">
            {t("settings.notes.meeting.transcript.speechSettings")}
          </Button>
        </Link>
      </Placeholder>
    );
  }
  if (!producer.ok && producer.reason === "no_language_model") {
    return (
      <Placeholder
        title={t("settings.notes.meeting.summary.noLanguageModel.title")}
        description={t(
          "settings.notes.meeting.summary.noLanguageModel.description",
        )}
      >
        <Link to="/settings/ai-models" search={{ tab: "language" }}>
          <Button variant="outline" size="sm">
            {t("settings.notes.meeting.summary.noLanguageModel.settings")}
          </Button>
        </Link>
      </Placeholder>
    );
  }
  if (!producer.ok && producer.reason === "local_models_unsupported") {
    return (
      <Placeholder
        title={t("settings.notes.meeting.summary.localUnsupported")}
      />
    );
  }
  if (
    !producer.ok &&
    (producer.reason === "not_ready" || producer.reason === "signed_out")
  ) {
    return (
      <Placeholder
        title={t("settings.notes.meeting.summary.emptyTitle")}
        description={t("settings.notes.meeting.summary.emptyDescription")}
      />
    );
  }
  if (outcome("ok")) {
    return (
      <Placeholder title={t("settings.notes.meeting.summary.emptyTitle")}>
        {writeButton}
      </Placeholder>
    );
  }
  if (outcome("too_short")) {
    return (
      <Placeholder
        title={t("settings.notes.meeting.summary.tooShort.title")}
        description={t("settings.notes.meeting.summary.tooShort.description")}
      >
        {writeButton}
      </Placeholder>
    );
  }
  if (outcome("no_speech")) {
    return (
      <Placeholder
        title={t("settings.notes.meeting.summary.noSpeech.title")}
        description={t("settings.notes.meeting.summary.noSpeech.description")}
      />
    );
  }
  return (
    <Placeholder
      title={t("settings.notes.meeting.summary.emptyTitle")}
      description={
        recordings.some((item) => state(item) === "failed")
          ? t("settings.notes.meeting.transcript.failed")
          : undefined
      }
    />
  );
}

function Placeholder({
  title,
  description,
  alert,
  children,
}: {
  title: string;
  description?: string;
  alert?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      role={alert ? "alert" : undefined}
      className="mx-4 mt-2 space-y-3 rounded-lg border border-dashed p-6 text-center"
    >
      <p className="text-sm">{title}</p>
      {description && (
        <p className="text-xs text-muted-foreground">{description}</p>
      )}
      {children && <div className="flex justify-center gap-2">{children}</div>}
    </div>
  );
}
