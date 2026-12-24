import { differenceInCalendarDays } from "date-fns";
import type { AskChatSummary } from "@/types/ask";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A chat stays the current one while its last question is newer than this. */
export const ASK_CHAT_FRESH_MS = 2 * HOUR_MS;

type ChatAge = Pick<AskChatSummary, "id" | "lastQuestionAtMs">;

const isFresh = (chat: ChatAge, nowMs: number) =>
  nowMs - chat.lastQuestionAtMs < ASK_CHAT_FRESH_MS;

/** The current chat when the app starts: the newest chat, if it is fresh. */
export function askChatAtStart(
  newest: ChatAge | undefined,
  nowMs: number,
): string | null {
  return newest && isFresh(newest, nowMs) ? newest.id : null;
}

/**
 * The current chat after a note opens. A different note starts a new chat
 * when the last question is old. The same note keeps the chat.
 */
export function askChatAfterNoteOpen(
  chat: ChatAge,
  previousNoteId: string | null,
  noteId: string,
  nowMs: number,
): string | null {
  return noteId === previousNoteId || isFresh(chat, nowMs) ? chat.id : null;
}

export type AskChatGroup = "today" | "yesterday" | "previous7Days" | "older";

export function askChatGroup(atMs: number, nowMs: number): AskChatGroup {
  const days = differenceInCalendarDays(nowMs, atMs);
  if (days < 1) return "today";
  if (days === 1) return "yesterday";
  if (days <= 7) return "previous7Days";
  return "older";
}

/** A short age: "now", "12m", "2h", "3d", then the date. */
export function formatAskAge(atMs: number, nowMs: number, locale: string) {
  const age = nowMs - atMs;
  const unit = (value: number, unit: "minute" | "hour" | "day") =>
    new Intl.NumberFormat(locale, {
      style: "unit",
      unit,
      unitDisplay: "narrow",
    }).format(value);
  if (age < MINUTE_MS)
    return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
      0,
      "second",
    );
  if (age < HOUR_MS) return unit(Math.floor(age / MINUTE_MS), "minute");
  if (age < DAY_MS) return unit(Math.floor(age / HOUR_MS), "hour");
  if (age < 7 * DAY_MS) return unit(Math.floor(age / DAY_MS), "day");
  return new Date(atMs).toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
  });
}
