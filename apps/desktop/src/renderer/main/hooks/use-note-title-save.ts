import { useEffect, useLayoutEffect, useMemo } from "react";
import { settleTitleSave, type NoteTitleDraft } from "@/notes/title-draft";
import { api } from "@/trpc/react";
import { debounce } from "../utils/debounce";

type SavedTitle = Pick<NoteTitleDraft, "id" | "title" | "remoteVersion">;
type TitleSaveDependencies = {
  mutation: ReturnType<typeof api.notes.updateNoteTitle.useMutation>;
  utils: ReturnType<typeof api.useUtils>;
  onSaved?: (saved: SavedTitle) => void;
  onReverted?: (id: string) => void;
};

interface TitleSaver {
  /** The title that is not saved yet. */
  getPendingTitle: () => NoteTitleDraft | null;
  setPendingTitle: (draft: NoteTitleDraft | null) => void;
  flush: () => Promise<void>;
  setDependencies: (dependencies: TitleSaveDependencies) => void;
  /** Returns the function for the unmount. */
  mount: (noteId: string) => () => void;
}

// Keep one writer for each note, including failed saves after navigation.
const titleSaves = new Map<string, TitleSaver>();

function createTitleSave(): TitleSaver {
  let dependencies: TitleSaveDependencies;
  // A previous note keeps its draft until navigation finishes saving it.
  let pendingTitle: NoteTitleDraft | null = null;
  let inFlight: Promise<boolean> | null = null;
  let mounted = 0;
  let cleanup: (() => void) | undefined;
  const save = (): Promise<boolean> => {
    if (inFlight) return inFlight;
    const pending = pendingTitle;
    if (!pending) return Promise.resolve(true);
    if (pending.title === pending.originalTitle) {
      pendingTitle = null;
      dependencies.onReverted?.(pending.id);
      void dependencies.utils.notes.getNoteById.invalidate({
        id: pending.id,
      });
      return Promise.resolve(true);
    }
    const saving = dependencies.mutation
      .mutateAsync({
        id: pending.id,
        title: pending.title,
        expectedRemoteVersion: pending.remoteVersion,
        originalTitle: pending.originalTitle,
      })
      .then(
        (saved) => {
          pendingTitle = settleTitleSave(pendingTitle, pending, saved);
          dependencies.onSaved?.(saved);
          void dependencies.utils.notes.getNotes.invalidate();
          void dependencies.utils.notes.getNoteById.invalidate({
            id: pending.id,
          });
          return true;
        },
        () => false,
      )
      .then((saved) => {
        inFlight = null;
        const next = pendingTitle;
        if (next && (saved || next.title !== pending.title))
          debouncedUpdateTitle();
        return saved;
      });
    inFlight = saving;
    return saving;
  };
  const debouncedUpdateTitle = debounce(() => void save(), 250);
  const flush = async () => {
    debouncedUpdateTitle.cancel();
    if (inFlight) await inFlight;
    debouncedUpdateTitle.cancel();
    while (pendingTitle) {
      const saved = await save();
      debouncedUpdateTitle.cancel();
      if (!saved) return;
    }
  };
  const setPendingTitle = (draft: NoteTitleDraft | null) => {
    pendingTitle = draft;
    if (draft) debouncedUpdateTitle();
    else debouncedUpdateTitle.cancel();
  };
  const saver: TitleSaver = {
    getPendingTitle: () => pendingTitle,
    setPendingTitle,
    flush,
    setDependencies: (next: TitleSaveDependencies) => {
      dependencies = next;
    },
    mount: (noteId: string) => {
      titleSaves.set(noteId, saver);
      mounted++;
      if (!cleanup) {
        cleanup = () => {
          if (mounted || pendingTitle || inFlight) return;
          unsubscribe();
          titleSaves.delete(noteId);
          cleanup = undefined;
        };
        const unsubscribe = window.electronAPI.notes.onBodyChange((change) => {
          if (change.deleted && change.noteId === noteId) {
            setPendingTitle(null);
            cleanup?.();
          }
        });
      }
      return () => {
        mounted--;
        if (mounted) return;
        if (pendingTitle || inFlight) void flush().finally(() => cleanup?.());
        else cleanup?.();
      };
    },
  };
  return saver;
}

export function useNoteTitleSave(
  noteId: string | null,
  onSaved?: (saved: SavedTitle) => void,
  onReverted?: (id: string) => void,
) {
  const mutation = api.notes.updateNoteTitle.useMutation();
  const utils = api.useUtils();
  const saver = useMemo(
    () => (noteId && titleSaves.get(noteId)) || createTitleSave(),
    [noteId],
  );
  useLayoutEffect(() =>
    saver.setDependencies({ mutation, utils, onSaved, onReverted }),
  );
  useEffect(
    () => (noteId === null ? undefined : saver.mount(noteId)),
    [noteId, saver],
  );

  return {
    getPendingTitle: saver.getPendingTitle,
    setPendingTitle: saver.setPendingTitle,
    flushTitle: saver.flush,
  };
}
