import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type {
  AskChat,
  AskChatSummary,
  AskError,
  AskMessage,
  AskNoteRef,
  StoredAskSource,
} from "../types/ask";
import { noteDisplayTitle } from "../notes/title";
import { db } from "./index";
import { askChats, askMessages, notes, type AskMessageRow } from "./schema";
import type { SyncDatabase } from "./settings-sync/types";
import {
  noteOwnerAccountId,
  visibleNotesWhere,
  visibleOwnerWhere,
} from "./user-data-account";

const MAX_TITLE_LENGTH = 60;

/** The start of the first question. */
const titleOf = (question: string) => {
  const text = question.replace(/\s+/g, " ").trim();
  return text.length > MAX_TITLE_LENGTH
    ? `${text.slice(0, MAX_TITLE_LENGTH).trimEnd()}…`
    : text;
};

const chatWhere = (chatId: string) =>
  and(eq(askChats.id, chatId), visibleOwnerWhere(askChats.accountId));

/** Oldest first; a question comes before its answer. */
const messagesOf = (chatId: string, database: SyncDatabase = db) =>
  database
    .select()
    .from(askMessages)
    .where(eq(askMessages.chatId, chatId))
    .orderBy(asc(askMessages.createdAtMs), desc(askMessages.role))
    .all();

/** The titles that the app shows now, of the notes that this user sees. */
export function noteTitles(noteIds: Iterable<string>): Map<string, string> {
  const rows = db
    .select({
      id: notes.id,
      title: notes.title,
      // The text is only for the title of a note that has none.
      content: sql<string>`iif(trim(${notes.title}) = '', ${notes.content}, '')`,
    })
    .from(notes)
    .where(and(inArray(notes.id, [...new Set(noteIds)]), visibleNotesWhere()))
    .all();
  return new Map(rows.map((row) => [row.id, noteDisplayTitle(row)]));
}

const noteRef = (
  { id, title }: AskMessageRow["notes"][number],
  titles: Map<string, string>,
): AskNoteRef => ({
  id,
  title: titles.get(id) ?? title,
  exists: titles.has(id),
});

const toMessage = (
  { id, role, text, notes, sources, suggestions, state, error }: AskMessageRow,
  titles: Map<string, string>,
): AskMessage => ({
  id,
  role,
  text,
  notes: notes.map((note) => noteRef(note, titles)),
  sources: (sources ?? []).map((source) =>
    "url" in source ? source : noteRef(source, titles),
  ),
  suggestions: suggestions ?? [],
  state,
  error,
});

/** Every chat of the user, newest question first. */
export function listAskChats(): AskChatSummary[] {
  const chats = db
    .select()
    .from(askChats)
    .where(visibleOwnerWhere(askChats.accountId))
    .orderBy(desc(askChats.lastQuestionAtMs))
    .all();
  const questions = db
    .select({ chatId: askMessages.chatId, notes: askMessages.notes })
    .from(askMessages)
    .where(eq(askMessages.role, "user"))
    .orderBy(asc(askMessages.createdAtMs))
    .all();
  const byChat = Map.groupBy(questions, ({ chatId }) => chatId);
  const titles = noteTitles(
    questions.flatMap((question) => question.notes.map(({ id }) => id)),
  );
  return chats.map(({ id, title, lastQuestionAtMs }) => {
    const chatNotes = (byChat.get(id) ?? []).flatMap((row) => row.notes);
    const once = new Map(chatNotes.map((note) => [note.id, note]));
    return {
      id,
      title,
      lastQuestionAtMs,
      notes: [...once.values()].map((note) => noteRef(note, titles)),
    };
  });
}

export function getAskChat(chatId: string): AskChat | null {
  const chat = db.select().from(askChats).where(chatWhere(chatId)).get();
  if (!chat) return null;
  const rows = messagesOf(chatId);
  const titles = noteTitles(
    rows
      .flatMap(({ notes, sources }) => [...notes, ...(sources ?? [])])
      .flatMap((ref) => ("id" in ref ? ref.id : [])),
  );
  return {
    id: chat.id,
    title: chat.title,
    lastQuestionAtMs: chat.lastQuestionAtMs,
    messages: rows.map((row) => toMessage(row, titles)),
  };
}

/**
 * Adds a question, and the empty answer that is going to be written. Without a
 * chat of this id, in a new chat.
 */
export function addAskQuestion(
  chatId: string | null,
  text: string,
  questionNotes: AskMessageRow["notes"],
): { chatId: string; answerId: string } {
  return db.transaction((tx) => {
    const now = Date.now();
    const chat = chatId
      ? tx
          .update(askChats)
          .set({ lastQuestionAtMs: now })
          .where(chatWhere(chatId))
          .returning()
          .get()
      : undefined;
    const id =
      chat?.id ??
      tx
        .insert(askChats)
        .values({
          id: randomUUID(),
          accountId: noteOwnerAccountId(),
          title: titleOf(text),
          createdAtMs: now,
          lastQuestionAtMs: now,
        })
        .returning()
        .get().id;
    const answerId = randomUUID();
    const row = { chatId: id, createdAtMs: now };
    tx.insert(askMessages)
      .values([
        {
          ...row,
          id: randomUUID(),
          role: "user",
          text,
          notes: questionNotes,
          state: "done",
        },
        {
          ...row,
          id: answerId,
          role: "assistant",
          text: "",
          notes: [],
          state: "writing",
        },
      ])
      .run();
    return { chatId: id, answerId };
  });
}

/** The last answer, to write it again. Null when there is none to write. */
export function restartAskAnswer(chatId: string): string | null {
  return db.transaction((tx) => {
    const last = messagesOf(chatId, tx).at(-1);
    if (last?.role !== "assistant" || last.state === "writing") return null;
    tx.update(askMessages)
      .set({ state: "writing", error: null })
      .where(eq(askMessages.id, last.id))
      .run();
    return last.id;
  });
}

/**
 * An answer that is written again keeps its old text when the new one fails, or
 * has no text. A new one that is only cut short is shown.
 */
export function endAskAnswer(
  answerId: string,
  {
    state,
    text,
    sources = [],
    suggestions = [],
    error,
  }: {
    state: "done" | "stopped" | "failed";
    text: string;
    sources?: StoredAskSource[];
    suggestions?: string[];
    error?: AskError;
  },
): void {
  const where = eq(askMessages.id, answerId);
  const old = db
    .select({ text: askMessages.text })
    .from(askMessages)
    .where(where)
    .get();
  const hasNoAnswer = state === "failed" && error?.code !== "cut_short";
  const keepsOld = !text || (hasNoAnswer && !!old?.text);
  db.update(askMessages)
    .set({
      state,
      error,
      ...(keepsOld ? {} : { text, sources, suggestions }),
    })
    .where(where)
    .run();
}

/** At app start: no answer is being written. */
export function stopUnfinishedAskAnswers(): void {
  db.update(askMessages)
    .set({ state: "stopped" })
    .where(eq(askMessages.state, "writing"))
    .run();
}

export function renameAskChat(chatId: string, title: string): void {
  db.update(askChats).set({ title }).where(chatWhere(chatId)).run();
}

export function deleteAskChat(chatId: string): void {
  db.delete(askChats).where(chatWhere(chatId)).run();
}
