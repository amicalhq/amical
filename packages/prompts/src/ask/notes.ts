/**
 * The notes, the results of the tools and the chat, as text for the model. The caller gives the most
 * characters for each of them, because models differ in how much they can read, and gets the number of
 * characters before the cut.
 */

import { joinAskSources } from './sources.js';

export interface AskPromptNote {
  noteId: string;
  title: string;
  /** ISO 8601. */
  createdAt: string;
  /** What the user typed. */
  typedText: string;
  summary: string | null;
  transcripts: readonly { startedAt: string; text: string }[];
  /** The note has more text. */
  truncated: boolean;
}

export type AskPromptToolOutput =
  | {
      notes: readonly { noteId: string; title: string; createdAt: string; passage: string }[];
      /** More notes match. */
      hasMore: boolean;
    }
  | { note: AskPromptNote | null }
  | { error: string };

export interface AskPromptMessage {
  role: 'user' | 'assistant';
  text: string;
  sources?: readonly { noteId?: string }[];
}

/** Writes a time as "Thursday 2026-12-24 10:00", on the clock of the user. */
export function askClock(timeZone: string): (time: string) => string {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return time => {
    const parts = Object.fromEntries(
      format.formatToParts(new Date(time)).map(({ type, value }) => [type, value])
    );
    return `${parts.weekday} ${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  };
}

const NOTE_IS_CUT = '\n[The note continues. This text is cut.]';

function noteText(note: AskPromptNote, clock: (time: string) => string): string {
  const parts = [`Created: ${clock(note.createdAt)}`];
  if (note.summary?.trim()) parts.push(`# Summary\n${note.summary.trim()}`);
  if (note.typedText.trim()) parts.push(`# My notes\n${note.typedText.trim()}`);
  for (const { startedAt, text } of note.transcripts) {
    parts.push(`# Transcript of ${clock(startedAt)}\n${text.trim()}`);
  }
  return parts.join('\n\n') + (note.truncated ? NOTE_IS_CUT : '');
}

const charsOf = (texts: readonly string[]) => texts.reduce((sum, text) => sum + text.length, 0);

/** Cuts texts to one limit for all of them, the last ones first, and says so in their place. */
function cutTexts(texts: readonly string[], limit: number, mark: string): string[] {
  let left = limit;
  return texts.map(full => {
    const text = full.slice(0, left);
    left -= text.length;
    return text.length < full.length ? text + mark : text;
  });
}

/** The focus notes, each in its own tag. */
export function askNotesText(
  notes: readonly AskPromptNote[],
  { timeZone, maxChars }: { timeZone: string; maxChars: number }
): { text: string; chars: number } {
  const clock = askClock(timeZone);
  const full = notes.map(note => noteText(note, clock));
  const cut = cutTexts(full, maxChars, NOTE_IS_CUT);
  const text = notes
    .map(
      ({ noteId, title }, index) =>
        `<note noteId="${noteId}" title=${JSON.stringify(title)}>\n${cut[index]}\n</note>`
    )
    .join('\n\n');
  return { text, chars: charsOf(full) };
}

/** The results of all tool calls of an answer, oldest first. */
export function askToolOutputTexts(
  outputs: readonly AskPromptToolOutput[],
  { timeZone, maxChars }: { timeZone: string; maxChars: number }
): { texts: string[]; chars: number } {
  const clock = askClock(timeZone);
  const full = outputs.map(output => {
    if ('error' in output) return `Error: ${output.error}`;
    if ('note' in output) {
      const { note } = output;
      return note ? `Title: ${note.title}\n${noteText(note, clock)}` : 'No such note.';
    }
    if (output.notes.length === 0) return 'No note was found.';
    const found = JSON.stringify(
      output.notes.map(({ noteId, title, createdAt, passage }) => ({
        noteId,
        title,
        date: clock(createdAt),
        passage,
      }))
    );
    return output.hasMore
      ? `${found}\n[More notes match. To see them, use a higher limit, fewer days or other words.]`
      : found;
  });
  const mark = '\n[The text is cut. You can read no more notes for this answer.]';
  return { texts: cutTexts(full, maxChars, mark), chars: charsOf(full) };
}

/** The chat before the question, as the model wrote and read it. The oldest messages go first. */
export function askHistory(
  history: readonly AskPromptMessage[],
  { maxChars }: { maxChars: number }
): { messages: { role: 'user' | 'assistant'; text: string }[]; chars: number } {
  const full = history
    // A stopped answer can be empty.
    .filter(({ text }) => text)
    .map(({ role, text, sources }) => {
      const ids = sources?.flatMap(({ noteId }) => noteId ?? []) ?? [];
      return { role, text: joinAskSources(text, ids) };
    });
  const chars = charsOf(full.map(({ text }) => text));
  let start = 0;
  for (let left = chars; left > maxChars; start++) left -= full[start]!.text.length;
  // An answer without its question says nothing.
  if (full[start]?.role === 'assistant') start += 1;
  return { messages: full.slice(start), chars };
}
