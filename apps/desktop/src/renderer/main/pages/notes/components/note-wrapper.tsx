import { useState, useEffect, useRef, useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useHasChanged } from "@/hooks/useHasChanged";
import { api } from "@/trpc/react";
import { toast } from "sonner";
import Note from "./note";
import { NoteEditor } from "./note-editor";
import { NoteTabs, type NoteTab } from "./note-tabs";
import { FileTextIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { autoNoteTitle } from "@/notes/title";
import { useMeetingNoteState } from "@/renderer/main/hooks/use-meeting-note-state";
import { useNoteTitleSave } from "@/renderer/main/hooks/use-note-title-save";

type NotePageProps = {
  noteId: string;
  onBack?: () => void;
  autoRecord?: boolean;
  /** The tab that opens; without it, the note says it. */
  initialTab?: NoteTab;
};

export default function NotePage({
  noteId,
  onBack,
  autoRecord,
  initialTab,
}: NotePageProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const utils = api.useUtils();
  const startRecordingMutation = api.recording.signalStart.useMutation();

  // State
  const [noteTitle, setNoteTitle] = useState("");
  const [isSyncing, setIsSyncing] = useState(false);
  const [noteIcon, setNoteIcon] = useState<string | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  const noteState = useMeetingNoteState(noteId);

  // Refs
  const noteRef = useRef<typeof note>(null);
  const autoRecordTriggeredRef = useRef(false);
  const { getPendingTitle, setPendingTitle } = useNoteTitleSave(
    noteId,
    (saved) => {
      if (noteRef.current?.id === saved.id)
        noteRef.current = {
          ...noteRef.current,
          title: saved.title,
          remoteVersion: saved.remoteVersion,
        };
    },
    (id) => {
      if (noteRef.current?.id === id) setNoteTitle(noteRef.current.title);
    },
  );

  // Fetch note data
  const {
    data: note,
    isLoading,
    isError,
  } = api.notes.getNoteById.useQuery(
    { id: noteId },
    {
      enabled: !!noteId,
    },
  );

  // Update emoji mutation
  const updateNoteIconMutation = api.notes.updateNoteIcon.useMutation({
    onSuccess: () => {
      utils.notes.getNotes.invalidate();
      utils.notes.getNoteById.invalidate({ id: noteId });
      toast.success(t("settings.notes.toast.emojiUpdated"));
    },
    onError: (error) => {
      toast.error(
        t("settings.notes.toast.emojiUpdateFailed", { message: error.message }),
      );
    },
  });

  // Delete mutation
  const deleteMutation = api.notes.deleteNote.useMutation({
    onSuccess: () => {
      utils.notes.getNotes.invalidate();
      // Use onBack if provided, otherwise navigate
      if (onBack) {
        onBack();
      } else {
        navigate({ to: "/notes" });
      }
      toast.success(t("settings.notes.toast.deleted"));
    },
    onError: (error) => {
      toast.error(
        t("settings.notes.toast.deleteFailed", { message: error.message }),
      );
    },
  });

  // Update note ref and set initial title and emoji
  useEffect(() => {
    noteRef.current = note;
    if (note) {
      // oxlint-disable-next-line react/set-state-in-effect -- The title that is not saved yet is not React state.
      setNoteTitle(getPendingTitle()?.title ?? note.title);
      setNoteIcon(note.icon || null);
    }
  }, [note, getPendingTitle]);

  // Handle sync status change from NoteEditor
  const handleSyncStatusChange = useCallback((syncing: boolean) => {
    setIsSyncing(syncing);
  }, []);

  // Reset state when noteId changes
  const isNewNote = useHasChanged(noteId);
  if (isNewNote) setEditorReady(false);
  useEffect(() => {
    autoRecordTriggeredRef.current = false;
  }, [noteId]);

  // Handle editor ready
  const handleEditorReady = useCallback(() => {
    setEditorReady(true);
  }, []);

  // Auto-start recording when editor is ready and autoRecord flag is set
  useEffect(() => {
    if (editorReady && autoRecord && !autoRecordTriggeredRef.current) {
      autoRecordTriggeredRef.current = true;
      startRecordingMutation.mutateAsync().catch((error) => {
        console.error("Failed to auto-start recording:", error);
      });
    }
  }, [editorReady, autoRecord, startRecordingMutation]);

  // Handle title change
  const handleTitleChange = useCallback(
    (newTitle: string) => {
      setNoteTitle(newTitle);
      const pending = getPendingTitle();
      const remoteVersion = pending
        ? pending.remoteVersion
        : (noteRef.current?.remoteVersion ?? null);
      const originalTitle = pending?.originalTitle ?? noteTitle;
      setPendingTitle({
        id: noteId,
        title: newTitle,
        remoteVersion,
        originalTitle,
      });
    },
    [getPendingTitle, setPendingTitle, noteTitle, noteId],
  );

  // Handle delete
  const handleDelete = useCallback(() => {
    deleteMutation.mutate({ id: noteId });
  }, [noteId, deleteMutation]);

  // Handle emoji change
  const handleEmojiChange = useCallback(
    (emoji: string | null) => {
      setNoteIcon(emoji);
      updateNoteIconMutation.mutate({
        id: noteId,
        icon: emoji,
        expectedRemoteVersion: noteRef.current?.remoteVersion,
        originalIcon: noteIcon,
      });
    },
    [noteId, noteIcon, updateNoteIconMutation],
  );

  // Note not found state
  if (!isLoading && (!note || isError)) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4">
        <FileTextIcon className="h-12 w-12 text-muted-foreground" />
        <p className="text-muted-foreground">{t("settings.notes.notFound")}</p>
        <Button
          variant="outline"
          onClick={() => {
            if (onBack) {
              onBack();
            } else {
              navigate({ to: "/notes" });
            }
          }}
        >
          {t("settings.notes.backToNotes")}
        </Button>
      </div>
    );
  }

  const lastEditDate = new Date(note?.updatedAt ?? 0);

  // Use the presentational component
  return (
    <Note
      noteId={noteId}
      noteTitle={noteTitle}
      autoTitle={autoNoteTitle(note?.content)}
      noteEmoji={noteIcon}
      isLoading={isLoading}
      isSyncing={isSyncing}
      isReadOnly={note?.isReadOnly}
      lastEditDate={lastEditDate}
      onTitleChange={handleTitleChange}
      onDelete={handleDelete}
      onEmojiChange={handleEmojiChange}
      onBack={onBack}
      isDeleting={deleteMutation.isPending}
    >
      {note?.syncError && (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          {t("settings.notes.cloud.error", { reason: note.syncError })}
        </p>
      )}
      <NoteTabs
        key={noteId}
        noteId={noteId}
        state={noteState}
        initialTab={initialTab}
      >
        <NoteEditor
          noteId={noteId}
          onSyncStatusChange={handleSyncStatusChange}
          onReady={handleEditorReady}
        />
      </NoteTabs>
    </Note>
  );
}
