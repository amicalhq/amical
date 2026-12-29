import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { NodeSelection, Selection } from "@tiptap/pm/state";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { NoteBody } from "@/notes/types";
import type { ElectronAPI } from "@/types/electron-api";
import {
  NoteEditing,
  noteEditorExtensions,
} from "@/renderer/main/components/editor/note-extensions";
import {
  NoteDocProvider,
  type NoteSaveIssue,
} from "@/renderer/main/providers/note-doc-provider";

interface NoteEditorProps {
  /** The id of the text in `api`. */
  noteId: string;
  /** Where the text is. The default is the notes. */
  api?: ElectronAPI["notes"];
  /** The text shows, and cannot be changed. */
  readOnly?: boolean;
  /** The cursor goes into the text when it opens. The default is true. */
  autoFocus?: boolean;
  onSyncStatusChange?: (isSyncing: boolean) => void;
  onReady?: () => void;
}

/** Without a cursor, the editor drops a paste of dictated text. */
function focusAtEnd({ view }: Editor) {
  const { doc, tr } = view.state;
  const end = Selection.atEnd(doc);
  // A paste would replace a selected line, for example.
  const cursor =
    end instanceof NodeSelection
      ? new GapCursor(doc.resolve(doc.content.size))
      : end;
  view.dispatch(tr.setSelection(cursor));
  view.focus();
}

/** One document in an editor. Another document needs a new editor. */
function NoteDocEditor({
  provider,
  isEditable,
  hasFocus,
  onReady,
}: {
  provider: NoteDocProvider;
  isEditable: boolean;
  hasFocus: boolean;
  onReady?: () => void;
}) {
  const { t } = useTranslation();
  const placeholder = t("settings.notes.note.bodyPlaceholder");
  const editor = useEditor({
    extensions: noteEditorExtensions(provider.doc, placeholder),
    editable: isEditable,
    // Without it, the editor deletes blocks that it does not know.
    enableContentCheck: true,
    onContentError: () => provider.reopen(),
    // Pasted text keeps its characters. Only addresses become links.
    enablePasteRules: [NoteEditing.name],
    editorProps: {
      attributes: { class: "note-editor", "aria-placeholder": placeholder },
      handleDOMEvents: {
        compositionstart: () => provider.startComposition(),
        compositionend: () => provider.endComposition(),
      },
    },
    onCreate: ({ editor }) => {
      if (hasFocus) focusAtEnd(editor);
      onReady?.();
    },
  });

  useEffect(() => editor.setEditable(isEditable, false), [editor, isEditable]);

  return <EditorContent editor={editor} />;
}

function OpenNote({
  provider,
  readOnly,
  autoFocus = true,
  onSyncStatusChange,
  onReady,
}: { provider: NoteDocProvider } & Omit<NoteEditorProps, "noteId" | "api">) {
  const { t } = useTranslation();
  const [issue, setIssue] = useState<NoteSaveIssue>(null);
  // The provider is not React state: a render must not read it.
  const [isReadOnly, setIsReadOnly] = useState(provider.isReadOnly);
  const [isEditable, setIsEditable] = useState(provider.isEditable);
  const [{ doc, hasFocus }, setOpenDoc] = useState({
    doc: provider.doc,
    hasFocus: autoFocus,
  });
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    provider.listen({
      onStatus: (isPending, nextIssue) => {
        onSyncStatusChange?.(isPending);
        setIssue(nextIssue);
        setIsReadOnly(provider.isReadOnly);
        setIsEditable(provider.isEditable);
      },
      onDoc: () =>
        setOpenDoc({
          doc: provider.doc,
          hasFocus: !!container.current?.contains(document.activeElement),
        }),
    });
  }, [provider, onSyncStatusChange]);

  const message = issue ?? (isReadOnly ? "readOnly" : null);
  return (
    <div className="flex flex-col" ref={container}>
      {message && (
        <div role="alert" className="p-4 text-sm">
          {t(
            `settings.notes.recovery.${message === "deleted" ? "deletedNote" : message}`,
          )}
        </div>
      )}
      <NoteDocEditor
        key={doc.guid}
        provider={provider}
        isEditable={isEditable && !readOnly}
        hasFocus={hasFocus}
        onReady={onReady}
      />
    </div>
  );
}

export function NoteEditor({
  noteId,
  api = window.electronAPI.notes,
  readOnly,
  autoFocus,
  onSyncStatusChange,
  onReady,
}: NoteEditorProps): React.ReactNode {
  const { t } = useTranslation();
  const [opened, setOpened] = useState<{
    noteId: string;
    /** Null if the note could not be read. */
    body: NoteBody | null;
    provider: NoteDocProvider | null;
  } | null>(null);

  useEffect(() => {
    let body: NoteBody | null = null;
    let provider: NoteDocProvider | null = null;
    try {
      body = api.loadBody(noteId);
      if (body.status === "ready") provider = new NoteDocProvider(body, api);
    } catch {
      // Shown below.
    }
    // oxlint-disable-next-line react/set-state-in-effect -- The cleanup must destroy the provider.
    setOpened({ noteId, body, provider });

    const flushBeforeClose = (event: BeforeUnloadEvent) => {
      if (provider && !provider.flush()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", flushBeforeClose);
    return () => {
      window.removeEventListener("beforeunload", flushBeforeClose);
      provider?.destroy();
    };
  }, [noteId, api]);

  if (opened?.noteId !== noteId) {
    return (
      <div className="flex items-center justify-center min-h-[200px]">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  const { body, provider } = opened;
  if (body?.status === "blocked")
    return (
      <div className="space-y-3 p-4">
        <p role="alert">{t("settings.notes.recovery.blocked")}</p>
        <details>
          <summary>{t("settings.notes.recovery.details")}</summary>
          <p>{body.reason}</p>
        </details>
      </div>
    );
  if (body?.status === "deleted")
    return <p role="alert">{t("settings.notes.recovery.deletedNote")}</p>;
  if (!provider)
    return <p role="alert">{t("settings.notes.recovery.loadFailed")}</p>;

  return (
    <OpenNote
      key={noteId}
      provider={provider}
      readOnly={readOnly}
      autoFocus={autoFocus}
      onSyncStatusChange={onSyncStatusChange}
      onReady={onReady}
    />
  );
}
