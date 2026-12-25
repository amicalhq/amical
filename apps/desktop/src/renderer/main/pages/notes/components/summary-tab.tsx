import { useState, type ReactNode } from "react";
import {
  Copy,
  Languages,
  MoreHorizontal,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { noteDocToMarkdown } from "@amical/note-doc";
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
import type { NoteRecordingState } from "@/services/note-recording/recording-notices";
import { NoteEditor } from "./note-editor";
import { NoteNotice } from "./note-notice";
import { ProgressCard } from "./progress-card";
import {
  CancelButton,
  summaryProblem,
  SummaryProblemNotice,
  type SummaryActions,
  type SummaryProblem,
} from "./summary-problem";
import { hasOutcome, isCapturing, isTranscribing } from "./transcript-lines";

type Recording = MeetingNoteState["recordings"][number];
type Generation = NonNullable<NoteSummaryState["generation"]>;

type SummaryTabProps = {
  noteId: string;
  recordings: Recording[];
  uploads: NoteRecordingState["uploads"];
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
  // The automatic summary after the recording reads all recordings of the note.
  const capturing = props.recordings.some(isCapturing);
  const actions: SummaryActions = {
    // A summary can be written, also when only a short transcript is there.
    canWrite:
      !capturing && (producer.ok || producer.reason === "no_transcript"),
    write: (language, replacesRevision) =>
      request.mutate({ noteId, language, replacesRevision }),
    cancel: generation
      ? () => cancel.mutate({ generationId: generation.id })
      : undefined,
    retry: (replacesRevision) =>
      failed && retry.mutate({ generationId: failed.id, replacesRevision }),
    busy: request.isPending || retry.isPending,
  };
  const problem = summaryProblem(props.recordings, props.uploads, summary);
  if (summary.view) {
    return (
      <SummaryView
        {...props}
        view={summary.view}
        problem={problem}
        actions={actions}
      />
    );
  }
  return problem ? (
    <div className="px-4 pt-2">
      <SummaryProblemNotice
        problem={problem}
        actions={actions}
        onRetry={() => actions.retry()}
      />
    </div>
  ) : (
    <SummaryPlaceholder {...props} actions={actions} />
  );
}

/** The text of the step that a run is at. */
function useRunTitle() {
  const { t } = useTranslation();
  return ({ state }: Generation) =>
    state === "waiting_transcript"
      ? t("settings.notes.meeting.summary.progress.waitingTranscript")
      : t("settings.notes.meeting.summary.progress.writing");
}

function SummaryView({
  noteId,
  summary,
  view,
  problem,
  actions,
}: SummaryTabProps & {
  view: NonNullable<NoteSummaryState["view"]>;
  problem: SummaryProblem | null;
  actions: SummaryActions;
}) {
  const { t } = useTranslation();
  const runTitle = useRunTitle();
  const { generation } = summary;
  // What waits for "Replace your edits?".
  const [replacing, setReplacing] = useState<(() => void) | null>(null);
  const deleteView = api.meetingNotes.deleteView.useMutation();

  // The run writes over the text, so the text is closed while it goes on.
  const locked = generation?.trigger === "user";
  // With edits, the user says first that the new text can replace them.
  const replace = (action: (replacesRevision: number) => void) => {
    if (view.edited) setReplacing(() => () => action(view.revision));
    else action(view.revision);
  };
  const copy = async () => {
    const body = window.electronAPI.noteViews.loadBody(view.id);
    if (body.status !== "ready") return;
    await navigator.clipboard.writeText(noteDocToMarkdown(body.state));
    toast.success(t("settings.notes.meeting.summary.copied"));
  };
  const canRewrite = actions.canWrite && !generation && !view.readOnly;

  return (
    <div className="pb-8">
      <div className="space-y-2 px-4 pt-2">
        {problem ? (
          <SummaryProblemNotice
            problem={problem}
            hasSummary
            actions={actions}
            onRetry={() => replace(actions.retry)}
          />
        ) : (
          generation && (
            <NoteNotice
              tone="busy"
              title={runTitle(generation)}
              description={
                locked ? t("settings.notes.meeting.summary.locked") : undefined
              }
            >
              <CancelButton actions={actions} />
            </NoteNotice>
          )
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
                      replace((revision) =>
                        actions.write(view.language, revision),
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
                          replace((revision) =>
                            actions.write(language, revision),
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
        noteId={view.id}
        api={window.electronAPI.noteViews}
        readOnly={locked}
        // It can come while the user types the title.
        autoFocus={false}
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

/** What shows in place of a summary that is not there. */
function SummaryPlaceholder({
  recordings,
  summary,
  actions,
}: SummaryTabProps & { actions: SummaryActions }) {
  const { t } = useTranslation();
  const runTitle = useRunTitle();
  const stop = api.noteRecording.stop.useMutation();
  const { generation, producer } = summary;

  const capturing = recordings.some(isCapturing);
  const transcribing = recordings.find(isTranscribing);
  const writeButton = actions.canWrite && (
    <Button
      variant="outline"
      size="sm"
      disabled={actions.busy}
      onClick={() => actions.write(AUTO_LANGUAGE)}
    >
      {t("settings.notes.meeting.summary.write")}
    </Button>
  );
  const noSpeech = (
    <Placeholder title={t("settings.notes.meeting.transcript.noSpeech")} />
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
      <Placeholder title={t("settings.notes.meeting.summary.recording.title")}>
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
  if (producer.ok && producer.producer === "cloud") {
    // The automatic summary starts when the server has all audio.
    const uploading = recordings.some(
      ({ recording }) => recording.audioState === "on_device",
    );
    if (summary.empty && !uploading) return noSpeech;
    return (
      <Placeholder
        title={t("settings.notes.meeting.summary.emptyTitle")}
        description={
          uploading ? t("settings.notes.meeting.summary.uploading") : undefined
        }
      >
        {!uploading && writeButton}
      </Placeholder>
    );
  }
  if (recordings.some(hasOutcome("ok"))) {
    return (
      <Placeholder title={t("settings.notes.meeting.summary.emptyTitle")}>
        {writeButton}
      </Placeholder>
    );
  }
  if (recordings.some(hasOutcome("no_speech"))) return noSpeech;
  return <Placeholder title={t("settings.notes.meeting.summary.emptyTitle")} />;
}

/** An empty tab where nothing is wrong. A problem gets a NoteNotice. */
function Placeholder({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="mx-4 mt-2 space-y-3 rounded-lg border border-dashed p-6 text-center">
      <p className="text-sm">{title}</p>
      {description && (
        <p className="text-xs text-muted-foreground">{description}</p>
      )}
      {children && <div className="flex justify-center gap-2">{children}</div>}
    </div>
  );
}
