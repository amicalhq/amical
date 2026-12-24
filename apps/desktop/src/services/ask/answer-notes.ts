import {
  AskGetNoteInputSchema,
  AskSearchNotesInputSchema,
  type AskNote,
  type AskToolOutput,
} from "@amical/api-contracts/apps/v1";
import {
  ASK_GET_NOTE_TOOL,
  ASK_SEARCH_DEFAULT_RESULTS,
  ASK_SEARCH_MAX_RESULTS,
  ASK_SEARCH_NOTES_TOOL,
} from "@amical/prompts";
import { addDays, parseISO } from "date-fns";
import { searchNotes } from "../../db/note-search";
import { getNoteView, summaryViewId } from "../../db/note-views";
import { getNoteById } from "../../db/notes";
import { noteDisplayTitle } from "../../notes/title";
import { readTranscriptLines } from "../meeting-notes/transcript-text";
import type { NoteTranscriptStore } from "../meeting-notes/transcript-store";

type Transcripts = Pick<NoteTranscriptStore, "forNote" | "segments">;

/** The notes that a question was asked with. */
export async function focusNotes(
  transcripts: Transcripts,
  noteIds: string[],
): Promise<AskNote[]> {
  const focus: AskNote[] = [];
  for (const noteId of noteIds) {
    const note = await readNote(transcripts, noteId);
    if (note) focus.push(note);
  }
  return focus;
}

/** Runs the tool calls of one answer. */
export function noteTools(transcripts: Transcripts) {
  return async (name: string, input: unknown): Promise<AskToolOutput> => {
    if (name === ASK_SEARCH_NOTES_TOOL) {
      const search = AskSearchNotesInputSchema.safeParse(input);
      if (!search.success) return { error: "The input is wrong." };
      const { query, limit, from, to } = search.data;
      const { notes, hasMore } = await searchNotes({
        query,
        limit: Math.min(
          limit ?? ASK_SEARCH_DEFAULT_RESULTS,
          ASK_SEARCH_MAX_RESULTS,
        ),
        createdFrom: from ? parseISO(from) : undefined,
        createdBefore: to ? addDays(parseISO(to), 1) : undefined,
      });
      return {
        notes: notes.map(({ createdAt, ...note }) => ({
          ...note,
          createdAt: createdAt.toISOString(),
        })),
        hasMore,
      };
    }
    if (name === ASK_GET_NOTE_TOOL) {
      const get = AskGetNoteInputSchema.safeParse(input);
      if (!get.success) return { error: "The input is wrong." };
      return { note: await readNote(transcripts, get.data.noteId) };
    }
    return { error: "There is no such tool." };
  };
}

/** A note with all its text. Null when this user has no such note. */
async function readNote(
  transcripts: Transcripts,
  noteId: string,
): Promise<AskNote | null> {
  const note = await getNoteById(noteId);
  if (!note) return null;
  const spoken: AskNote["transcripts"] = [];
  for (const { recording, transcript } of transcripts.forNote(noteId)) {
    if (!transcript || transcript.lastSeq === 0) continue;
    // A local transcript has some minutes of one track, then of the other.
    const lines = readTranscriptLines(
      transcripts,
      recording,
      transcript.rev,
    ).sort((a, b) => a.startMs - b.startMs);
    spoken.push({
      startedAt: new Date(recording.startedAtMs).toISOString(),
      text: lines.map(({ text }) => text).join("\n"),
    });
  }
  return {
    noteId,
    title: noteDisplayTitle(note),
    createdAt: note.createdAt.toISOString(),
    typedText: note.content ?? "",
    summary: getNoteView(summaryViewId(noteId))?.content ?? null,
    transcripts: spoken,
    truncated: false,
  };
}
