import { setImmediate } from "node:timers/promises";
import { and, asc, desc, eq, gte, lt, sql } from "drizzle-orm";
import { noteDisplayTitle } from "../notes/title";
import { db } from "./index";
import { listNoteRecordings } from "./note-recordings";
import {
  bestTranscript,
  listNoteTranscripts,
  listTranscriptSegments,
} from "./note-transcripts";
import { summaryViewId } from "./note-views";
import {
  noteRecordings,
  notes,
  noteTranscripts,
  noteTranscriptSegments,
  noteViews,
} from "./schema";
import { visibleNotesWhere, visibleOwnerWhere } from "./user-data-account";

const PASSAGE_LENGTH = 600;
/** The transcript lines before and after a match that its passage has. */
const PASSAGE_LINES = 4;
const MAX_WORDS = 12;

export interface FoundNote {
  noteId: string;
  title: string;
  createdAt: Date;
  /** The text around the best match; the start of the note without a match. */
  passage: string;
}

/** Where a word is in a note: the most useful place for the passage first. */
type Place =
  | { kind: "text"; text: string; at: number }
  | {
      kind: "transcript";
      recordingId: string;
      rev: number;
      seq: number;
      word: string;
    }
  | { kind: "title" };

/**
 * Finds words in the titles, texts, summaries and transcripts of the notes
 * that this user sees. The most recent notes when the query has no word.
 */
export async function searchNotes({
  query,
  limit,
  createdFrom,
  createdBefore,
}: {
  query: string;
  limit: number;
  createdFrom?: Date;
  createdBefore?: Date;
}): Promise<{ notes: FoundNote[]; hasMore: boolean }> {
  const words = searchWords(query);
  const rows = db
    .select({
      id: notes.id,
      title: notes.title,
      content: notes.content,
      createdAt: notes.createdAt,
      summary: noteViews.content,
    })
    .from(notes)
    .leftJoin(
      noteViews,
      and(
        eq(noteViews.id, sql`${notes.id} || ${summaryViewId("")}`),
        visibleOwnerWhere(noteViews.accountId),
      ),
    )
    .where(
      and(
        visibleNotesWhere(),
        createdFrom && gte(notes.createdAt, createdFrom),
        createdBefore && lt(notes.createdAt, createdBefore),
      ),
    )
    .orderBy(desc(notes.updatedAt))
    .all();
  const texts = rows.map((row) => ({
    ...row,
    title: noteDisplayTitle(row),
    content: row.content ?? "",
    summary: row.summary ?? "",
  }));
  const found = (note: (typeof texts)[number], passage: string): FoundNote => ({
    noteId: note.id,
    title: note.title,
    createdAt: note.createdAt,
    passage,
  });
  if (words.length === 0) {
    return {
      notes: texts.slice(0, limit).map((note) => found(note, startOf(note))),
      hasMore: texts.length > limit,
    };
  }

  const scores = new Map<string, number>();
  const places = new Map<string, { weight: number; place: Place }>();
  const spokenPlaces = await transcriptPlaces(
    words,
    new Set(texts.map(({ id }) => id)),
  );
  const searched = texts.map(({ id, title, summary, content }) => ({
    id,
    title: title.toLowerCase(),
    parts: [summary, content].map((text) => ({
      text,
      lower: text.toLowerCase(),
    })),
  }));
  for (const word of words) {
    const matches = searched.flatMap(({ id, title, parts }) => {
      const inText = parts.flatMap(({ text, lower }): Place[] => {
        const at = lower.indexOf(word);
        return at < 0 ? [] : [{ kind: "text", text, at }];
      });
      const spoken = spokenPlaces.get(word)?.get(id);
      const all: Place[] = [...inText, ...(spoken ? [spoken] : [])];
      const inTitle = title.includes(word);
      if (inTitle) all.push({ kind: "title" });
      // A title says what the note is about; a text says it shorter than a
      // transcript, which has many words that do not matter.
      const value = (inTitle ? 2 : 0) + (inText.length > 0 ? 1 : 0) + 1;
      return all.length > 0 ? [{ id, value, place: all[0] }] : [];
    });
    // A word that most notes have says little.
    const weight = Math.log(1 + texts.length / matches.length);
    for (const { id, value, place } of matches) {
      scores.set(id, (scores.get(id) ?? 0) + weight * value);
      const best = places.get(id);
      if (
        !best ||
        (place.kind !== "title" &&
          (best.place.kind === "title" || weight > best.weight))
      ) {
        places.set(id, { weight, place });
      }
    }
  }
  const matches = texts
    .filter(({ id }) => scores.has(id))
    // Notes with the same score stay newest first.
    .sort((a, b) => scores.get(b.id)! - scores.get(a.id)!);
  return {
    notes: matches
      .slice(0, limit)
      .map((note) => found(note, passageOf(note, places.get(note.id)!.place))),
    hasMore: matches.length > limit,
  };
}

/** Lowercase words, each one once, without the punctuation around them. */
const searchWords = (query: string) =>
  [
    ...new Set(
      query
        .toLowerCase()
        .split(/\s+/)
        .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")),
    ),
  ]
    .filter(Boolean)
    .slice(0, MAX_WORDS);

/** For each word: the first line with it in the transcripts of these notes. */
async function transcriptPlaces(words: string[], noteIds: Set<string>) {
  const places = new Map(words.map((word) => [word, new Map<string, Place>()]));
  for (const { recordingId, noteId, rev } of shownTranscripts()) {
    if (!noteIds.has(noteId)) continue;
    const lines = db
      .select({
        seq: noteTranscriptSegments.seq,
        text: noteTranscriptSegments.text,
      })
      .from(noteTranscriptSegments)
      .where(
        and(
          eq(noteTranscriptSegments.recordingId, recordingId),
          eq(noteTranscriptSegments.rev, rev),
        ),
      )
      .orderBy(asc(noteTranscriptSegments.seq))
      .all()
      .map(({ seq, text }) => ({ seq, text: text.toLowerCase() }));
    for (const [word, found] of places) {
      const line =
        !found.has(noteId) && lines.find(({ text }) => text.includes(word));
      if (line) {
        const { seq } = line;
        found.set(noteId, { kind: "transcript", recordingId, rev, seq, word });
      }
    }
    // A dictation that runs in this process must not wait for all transcripts.
    await setImmediate();
  }
  return places;
}

/** Of each recording, oldest first: the transcript that shows. */
function shownTranscripts() {
  const rows = db
    .select({ noteId: noteRecordings.noteId, transcript: noteTranscripts })
    .from(noteTranscripts)
    .innerJoin(
      noteRecordings,
      eq(noteRecordings.id, noteTranscripts.recordingId),
    )
    .orderBy(asc(noteRecordings.startedAtMs))
    .all();
  const byRecording = Map.groupBy(rows, (row) => row.transcript.recordingId);
  return [...byRecording].flatMap(([recordingId, revs]) => {
    const shown = bestTranscript(revs.map(({ transcript }) => transcript));
    return shown
      ? [{ recordingId, noteId: revs[0].noteId, rev: shown.rev }]
      : [];
  });
}

/** A passage with the text a little before this place and after it. */
function cut(text: string, at = 0): string {
  const from = Math.max(0, at - PASSAGE_LENGTH / 3);
  return text.slice(from, from + PASSAGE_LENGTH).trim();
}

const startOf = (note: { id: string; content: string; summary: string }) =>
  cut(note.summary || note.content) || transcriptStart(note.id);

function transcriptStart(noteId: string): string {
  const recording = listNoteRecordings(noteId).at(0);
  if (!recording) return "";
  const transcript = bestTranscript(listNoteTranscripts([recording.id]));
  return transcript ? cut(textAround(recording.id, transcript.rev, 1)) : "";
}

function passageOf(
  note: { id: string; content: string; summary: string },
  place: Place,
): string {
  if (place.kind === "title") return startOf(note);
  if (place.kind === "text") return cut(place.text, place.at);
  const { recordingId, rev, seq, word } = place;
  const text = textAround(recordingId, rev, seq);
  return cut(text, text.toLowerCase().indexOf(word));
}

/** The text of the transcript lines around one line. */
const textAround = (recordingId: string, rev: number, seq: number) =>
  listTranscriptSegments(recordingId, rev, {
    afterSeq: seq - PASSAGE_LINES - 1,
    limit: 2 * PASSAGE_LINES + 1,
  })
    .map(({ text }) => text.trim())
    .join(" ");
