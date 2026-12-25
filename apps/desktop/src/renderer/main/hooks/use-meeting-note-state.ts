import { useState } from "react";
import type { MeetingNoteState } from "@/services/meeting-notes/transcript-store";
import { api } from "@/trpc/react";

/** The recordings and the summary of a note; null until they are here. */
export function useMeetingNoteState(
  noteId: string | null,
): MeetingNoteState | null {
  const [state, setState] = useState<MeetingNoteState | null>(null);
  api.meetingNotes.onNoteState.useSubscription(
    { noteId: noteId ?? "" },
    { enabled: !!noteId, onData: setState },
  );
  // The state of the note before this one is not shown.
  return state?.noteId === noteId ? state : null;
}
