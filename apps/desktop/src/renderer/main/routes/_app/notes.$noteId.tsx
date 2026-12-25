import { SyncIdSchema } from "@amical/api-contracts/apps/v1";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";
import { z } from "zod";
import { NOTE_TABS } from "../../pages/notes/components/note-tabs";
import NotePage from "../../pages/notes/components/note-wrapper";
import { useSettingsHeaderActions } from "../../components/settings-header-actions-context";
import { NotesPopoutHeaderAction } from "../../components/notes-popout-header-action";

const noteSearchSchema = z.object({
  autoRecord: z.preprocess((value) => {
    if (value === undefined) return undefined;
    if (typeof value === "boolean") return value;
    if (typeof value === "string") return value === "true";
    return undefined;
  }, z.boolean().optional()),
  // What the note window showed: its tab, and its Ask panel.
  tab: z.enum(NOTE_TABS).optional().catch(undefined),
  chat: z.string().optional().catch(undefined),
  draft: z
    .array(
      z.union([z.string(), z.object({ id: z.string(), title: z.string() })]),
    )
    .optional()
    .catch(undefined),
});

export const Route = createFileRoute("/_app/notes/$noteId")({
  component: NotePageWrapper,
  validateSearch: noteSearchSchema,
});

function NotePageWrapper() {
  const { noteId } = Route.useParams();
  const { autoRecord, tab } = Route.useSearch();
  const { setActions } = useSettingsHeaderActions();
  const validNoteId = SyncIdSchema.safeParse(noteId).success;

  useEffect(() => {
    if (!validNoteId) {
      setActions(null);
      return;
    }

    setActions(<NotesPopoutHeaderAction noteId={noteId} />);
  }, [noteId, validNoteId, setActions]);

  useEffect(() => {
    return () => {
      setActions(null);
    };
  }, [setActions]);

  return <NotePage noteId={noteId} autoRecord={autoRecord} initialTab={tab} />;
}
