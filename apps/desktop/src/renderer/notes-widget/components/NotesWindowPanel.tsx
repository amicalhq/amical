import { autoNoteTitle } from "@/notes/title";
import { useMeetingNoteState } from "@/renderer/main/hooks/use-meeting-note-state";
import { useNoteTitleSave } from "@/renderer/main/hooks/use-note-title-save";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Loader2, Plus, SquareArrowOutUpRight, X } from "lucide-react";
import { useHasChanged } from "@/hooks/useHasChanged";
import { api } from "@/trpc/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NEW_CHAT, useAsk } from "@/renderer/main/components/ask/ask-context";
import {
  AskDock,
  useAskDockPadding,
} from "@/renderer/main/components/ask/ask-dock";
import { EditedTime } from "@/renderer/main/pages/notes/components/edited-time";
import { NoteEditor } from "@/renderer/main/pages/notes/components/note-editor";
import { NoteRecordingRow } from "@/renderer/main/pages/notes/components/note-recording-row";
import {
  NoteTabs,
  type NoteTab,
} from "@/renderer/main/pages/notes/components/note-tabs";
import { isCapturing } from "@/renderer/main/pages/notes/components/transcript-lines";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";

/** The note of the address of this window. Without one, it makes a new note. */
export function NotesWindowPanel(): ReactNode {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const utils = api.useUtils();
  const preferencesQuery = api.settings.getPreferences.useQuery();
  const createNoteMutation = api.notes.createNote.useMutation();
  const closeNotesWindowMutation = api.widget.closeNotesWindow.useMutation();
  const navigateMainWindow = api.widget.navigateMainWindow.useMutation();
  const startRecordingMutation = api.recording.signalStart.useMutation();

  const { noteId } = useParams({ strict: false });
  const currentNoteId = noteId ?? null;
  const [noteTitle, setNoteTitle] = useState("");
  const [editorReady, setEditorReady] = useState(false);
  const isNewNote = useHasChanged(currentNoteId);
  if (isNewNote) setEditorReady(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const noteState = useMeetingNoteState(currentNoteId);
  // The widget has no notice for what this window shows.
  api.meetingNotes.shownInNoteWindow.useSubscription(
    { noteId: currentNoteId ?? "" },
    { enabled: currentNoteId !== null },
  );
  const tab = useRef<NoteTab>("notes");
  const { chatId, panel, draftRef } = useAsk();

  const { getPendingTitle, setPendingTitle, flushTitle } =
    useNoteTitleSave(currentNoteId);
  const currentNoteQuery = api.notes.getNoteById.useQuery(
    { id: currentNoteId ?? "" },
    { enabled: currentNoteId !== null },
  );
  const note = currentNoteQuery.data;
  useEffect(() => {
    if (currentNoteQuery.isError) {
      setPendingTitle(null);
      void navigate({ to: "/" });
    }
    // oxlint-disable-next-line react/set-state-in-effect -- The title that is not saved yet is not React state.
    setNoteTitle(getPendingTitle()?.title ?? note?.title ?? "");
  }, [
    currentNoteId,
    note,
    currentNoteQuery.isError,
    getPendingTitle,
    setPendingTitle,
    navigate,
  ]);

  const autoRecordPendingNoteIdRef = useRef<string | null>(null);
  const autoRecordStartedNoteIdRef = useRef<string | null>(null);

  const createAndSwitchToNewNote = async () => {
    if (createNoteMutation.isPending) {
      return;
    }

    try {
      const note = await createNoteMutation.mutateAsync({});

      void navigate({
        to: "/notes/$noteId",
        params: { noteId: note.id },
        search: {},
      });

      let autoRecord = preferencesQuery.data?.autoDictateOnNewNote;
      if (autoRecord === undefined) {
        try {
          const prefs = await utils.settings.getPreferences.fetch();
          autoRecord = prefs?.autoDictateOnNewNote;
        } catch {
          autoRecord = false;
        }
      }

      autoRecordStartedNoteIdRef.current = null;
      autoRecordPendingNoteIdRef.current = autoRecord ? note.id : null;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : t("errors.generic");
      toast.error(t("settings.notes.toast.createFailed", { message }));
    }
  };

  const openAndSwitchToExistingNote = async (noteId: string) => {
    try {
      const note = await utils.notes.getNoteById.fetch({ id: noteId });
      if (!note) {
        toast.error(t("settings.notes.notFound"));
        return;
      }

      autoRecordPendingNoteIdRef.current = null;
      autoRecordStartedNoteIdRef.current = null;
      void navigate({
        to: "/notes/$noteId",
        params: { noteId: note.id },
        search: {},
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : t("errors.generic");
      toast.error(t("settings.notes.toast.loadFailed", { message }));
    }
  };

  const openRequested = useEffectEvent((noteId?: string) => {
    if (noteId) void openAndSwitchToExistingNote(noteId);
    else void createAndSwitchToNewNote();
  });
  useEffect(
    () =>
      window.electronAPI.on("notes-window:open-requested", (noteId?: string) =>
        openRequested(noteId),
      ),
    [],
  );

  // The window opened for a new note.
  const openNewNote = useEffectEvent(() => {
    if (currentNoteId === null) void createAndSwitchToNewNote();
  });
  useEffect(() => openNewNote(), []);

  useEffect(() => {
    if (!editorReady || currentNoteId === null) {
      return;
    }
    if (autoRecordPendingNoteIdRef.current !== currentNoteId) {
      return;
    }
    if (autoRecordStartedNoteIdRef.current === currentNoteId) {
      return;
    }

    autoRecordStartedNoteIdRef.current = currentNoteId;
    startRecordingMutation.mutateAsync().catch((error) => {
      console.error("Failed to auto-start recording in notes window", error);
    });
  }, [currentNoteId, editorReady, startRecordingMutation]);

  const handleTitleChange = (value: string) => {
    setNoteTitle(value);
    if (currentNoteId !== null) {
      const previous = getPendingTitle();
      const remoteVersion = previous
        ? previous.remoteVersion
        : (note?.remoteVersion ?? null);
      const originalTitle = previous?.originalTitle ?? noteTitle;
      setPendingTitle({
        id: currentNoteId,
        title: value,
        remoteVersion,
        originalTitle,
      });
    }
  };

  const handleClose = async () => {
    try {
      await flushTitle();
      await closeNotesWindowMutation.mutateAsync();
    } catch (error) {
      console.error("Failed to close notes window widget", error);
    }
  };

  // The note goes on in the main window, with this tab and this Ask panel.
  const handleOpenInMain = () => {
    const search = new URLSearchParams({ tab: tab.current });
    if (panel !== "closed") {
      search.set("chat", chatId ?? NEW_CHAT);
      search.set("draft", JSON.stringify(draftRef.current));
    }
    navigateMainWindow.mutate({ route: `/notes/${currentNoteId}?${search}` });
    void handleClose();
  };

  const titlePlaceholder =
    autoNoteTitle(note?.content) || t("settings.notes.note.titlePlaceholder");
  // The row under the title has Record: "New note" waits until it ends.
  const capturing = noteState?.recordings.some(isCapturing) ?? false;

  return (
    <div className="h-full w-full p-[1px]">
      <div className="flex h-full w-full flex-col rounded-[22px] overflow-hidden border border-border/60 bg-background">
        <div
          className="h-12 shrink-0 pr-2 pl-4 border-b border-border/60 flex items-center gap-1"
          style={{ WebkitAppRegion: "drag" } as CSSProperties}
        >
          {currentNoteId === null ? (
            <p className="text-sm font-medium text-foreground truncate pr-3 flex-1 min-w-0">
              {createNoteMutation.isPending
                ? t("settings.notes.loading")
                : titlePlaceholder}
            </p>
          ) : (
            // The title is as wide as its text; the rest moves the window.
            <div className="flex min-w-0 flex-1">
              <Input
                value={noteTitle}
                onChange={(event) => handleTitleChange(event.target.value)}
                readOnly={note?.isReadOnly}
                className="h-8 w-auto min-w-24 max-w-full text-ellipsis [field-sizing:content] text-sm font-medium border-0 px-0 bg-transparent dark:bg-transparent rounded-none shadow-none focus-visible:ring-0 focus-visible:border-0"
                placeholder={titlePlaceholder}
                style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
              />
            </div>
          )}
          {currentNoteId !== null && (
            <HeaderButton
              label={t("settings.notes.note.actions.openInAmical")}
              onClick={handleOpenInMain}
            >
              <SquareArrowOutUpRight className="h-4 w-4" />
            </HeaderButton>
          )}
          {!capturing && (
            <HeaderButton
              label={t("settings.notes.create")}
              onClick={() => void createAndSwitchToNewNote()}
              disabled={createNoteMutation.isPending}
            >
              {createNoteMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
            </HeaderButton>
          )}
          <HeaderButton
            label={t("settings.notes.meeting.notice.close")}
            onClick={() => void handleClose()}
          >
            <X className="h-4 w-4" />
          </HeaderButton>
        </div>

        {currentNoteId === null ? (
          <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm">
            {createNoteMutation.isPending ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("settings.notes.loading")}
              </span>
            ) : (
              t("settings.notes.empty.description")
            )}
          </div>
        ) : (
          <>
            {/* Always in view, so Stop is too. */}
            <div className="mx-3 my-2 flex h-9 shrink-0 items-center">
              <NoteRecordingRow noteId={currentNoteId}>
                {note && (
                  <span className="flex min-w-0 pl-1">
                    <EditedTime
                      key={currentNoteId}
                      lastEditDate={new Date(note.updatedAt)}
                      isSyncing={isSyncing}
                    />
                  </span>
                )}
              </NoteRecordingRow>
            </div>
            {note?.syncError && (
              <p
                role="alert"
                className="shrink-0 px-4 pb-2 text-sm text-destructive"
              >
                {t("settings.notes.cloud.error", { reason: note.syncError })}
              </p>
            )}
            <NoteTabs
              key={currentNoteId}
              noteId={currentNoteId}
              state={noteState}
              onTabChange={(shown) => {
                tab.current = shown;
              }}
              scrollArea={(content) => <ScrollArea>{content}</ScrollArea>}
            >
              <NoteEditor
                noteId={currentNoteId}
                onSyncStatusChange={setIsSyncing}
                onReady={() => setEditorReady(true)}
              />
            </NoteTabs>
          </>
        )}
      </div>
    </div>
  );
}

function HeaderButton({
  label,
  ...props
}: { label: string } & React.ComponentProps<typeof Button>) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground hover:bg-accent"
      style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
      aria-label={label}
      title={label}
      {...props}
    />
  );
}

/** The area under the tabs: the open tab scrolls, with Ask over its end. */
function ScrollArea({ children }: { children: ReactNode }) {
  const askDockPadding = useAskDockPadding();
  const isAskOpen = useAsk().panel !== "closed";
  return (
    // Ask fits under the tabs, so the row with Stop stays in view. In a small
    // window the boxes above the tabs give it their space.
    <div
      className={cn(
        "relative flex-1 [--ask-dock-max:calc(100%-20px)]",
        isAskOpen ? "min-h-[156px]" : "min-h-0",
      )}
    >
      <div
        data-page-scroll
        className="h-full overflow-y-auto [container-type:size] [&_.note-editor]:min-h-[calc(100cqh-92px)]"
        style={{ paddingBottom: askDockPadding ?? 16 }}
      >
        {children}
      </div>
      <AskDock />
    </div>
  );
}
