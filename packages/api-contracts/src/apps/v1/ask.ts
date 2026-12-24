import { z } from 'zod';
import { ApiErrorDetailsSchema } from '../../error.js';
import { AppsV1IsoDateTimeSchema } from './common.js';
import { LowercaseUuidSchema } from './sync.js';

/**
 * Ask: questions of a user about their notes.
 *
 * POST /apps/v1/ask
 *
 * The client sends data, and the server makes the prompt from it. This route has its own host.
 *
 * The answer is 200 with `text/event-stream`: each event is one `data:` line with an AskEvent as JSON.
 * The last event is one of:
 * - `done`: the answer is complete.
 * - `tool_calls`: the server needs something from the device. Run each call, add `state` and the results
 *   to `rounds`, and send the request again. All other fields stay the same.
 * - `error`: the answer failed.
 *
 * The text of an answer is the `text` of all its requests, one after the other.
 *
 * - A stream that ends without one of these three events failed. So did a stream with no event for 60
 *   seconds: the server sends a `ping` when it has nothing else.
 * - To stop an answer, close the connection. To ask again, use a new `answerId` and no `rounds`.
 * - Ignore an event type, and fields, that the client does not know.
 * - Before the stream: 400, 401, 403 when this user cannot use Ask, 413, and 429 for too many requests in
 *   a minute. The daily limit is always the event `error` with `QUOTA_EXCEEDED`.
 */

export const ASK_LIMITS = {
  maxQuestionLength: 50_000,
  maxNotes: 20,
  /**
   * For the client, so that a request fits in `maxRequestBytes`: the most characters of text in `history`,
   * the same in `notes`, and the same in all results of an answer. Leave out the oldest messages first,
   * and cut notes and results at the end. The server cuts again for the model.
   */
  maxTextLength: 300_000,
  maxRequestBytes: 4 * 1024 * 1024,
} as const;

const AskNoteIdSchema = z.string().min(1).max(200);

/** A note with all its text. */
export const AskNoteSchema = z
  .object({
    noteId: AskNoteIdSchema,
    title: z.string(),
    createdAt: AppsV1IsoDateTimeSchema,
    /** What the user typed, as Markdown. */
    typedText: z.string(),
    /** The AI summary, as Markdown. */
    summary: z.string().nullable(),
    /**
     * One for each recording, oldest first. A line is `[10:14] You: …` or `[10:14] Others: …`, or
     * `[10:14] …` when the client does not know who speaks.
     */
    transcripts: z.array(
      z.object({ startedAt: AppsV1IsoDateTimeSchema, text: z.string() }).strict()
    ),
    /** The client left out a part of the text. */
    truncated: z.boolean(),
  })
  .strict();
export type AskNote = z.output<typeof AskNoteSchema>;

/**
 * What an answer is from: a note (`noteId`), or a page outside the app (`url`, `title`). The client keeps
 * the sources of an answer and sends them back in `history`. It shows a note that it knows, and an http(s)
 * address.
 */
export const AskSourceSchema = z
  .object({
    noteId: z.string().optional(),
    url: z.string().optional(),
    title: z.string().optional(),
  })
  .strip();
export type AskSource = z.output<typeof AskSourceSchema>;

export const AskHistoryMessageSchema = z
  .object({
    role: z.enum(['user', 'assistant']),
    text: z.string(),
    /** Of an answer. */
    sources: z.array(AskSourceSchema).optional(),
  })
  .strict();
export type AskHistoryMessage = z.output<typeof AskHistoryMessageSchema>;

/**
 * The tools that a client runs. A tool that changes gets a new name.
 *
 * - `search_notes`: AskSearchNotesInput → `{ notes, hasMore }`, the best match first
 * - `get_note`: AskGetNoteInput → `{ note }`, null for a note that does not exist
 *
 * Each call needs a result. For a tool that the client does not know, a wrong input, or a tool that
 * failed, it is `{ error }` with a few words for the model.
 */
export const AskSearchNotesInputSchema = z
  .object({
    /** Words to find. Empty = the most recent notes. */
    query: z.string(),
    /** Null = 8. More than 20 counts as 20. */
    limit: z.number().int().min(1).nullish(),
    /**
     * Only notes that were created from this day to that day, both included, in the time zone of the
     * user. They apply before `limit`.
     */
    from: z.iso.date().nullish(),
    to: z.iso.date().nullish(),
  })
  .strip();
export type AskSearchNotesInput = z.output<typeof AskSearchNotesInputSchema>;

export const AskGetNoteInputSchema = z.object({ noteId: z.string() }).strip();
export type AskGetNoteInput = z.output<typeof AskGetNoteInputSchema>;

export const AskFoundNoteSchema = z
  .object({
    noteId: AskNoteIdSchema,
    title: z.string(),
    createdAt: AppsV1IsoDateTimeSchema,
    /** The text around the best match, or the start of the note. */
    passage: z.string(),
  })
  .strict();
export type AskFoundNote = z.output<typeof AskFoundNoteSchema>;

export const AskToolOutputSchema = z.union([
  z
    .object({
      notes: z.array(AskFoundNoteSchema),
      /** More notes match than the client sends here. */
      hasMore: z.boolean(),
    })
    .strict(),
  z.object({ note: AskNoteSchema.nullable() }).strict(),
  z.object({ error: z.string() }).strict(),
]);
export type AskToolOutput = z.output<typeof AskToolOutputSchema>;

export const AskToolCallSchema = z
  .object({ callId: z.string(), name: z.string(), input: z.unknown() })
  .strip();
export type AskToolCall = z.output<typeof AskToolCallSchema>;

/** One `tool_calls` event and what the client did for it. */
export const AskRoundSchema = z
  .object({
    /** As it came. The client does not read it, and keeps it only until the answer ends. */
    state: z.string().min(1),
    /** One for each call. */
    results: z.array(z.object({ callId: z.string(), output: AskToolOutputSchema }).strict()),
  })
  .strict();
export type AskRound = z.output<typeof AskRoundSchema>;

export const AskRequestSchema = z
  .object({
    /** Made by the client. The server uses these two ids only in its logs. */
    chatId: LowercaseUuidSchema,
    /** The same for all requests of one answer. */
    answerId: LowercaseUuidSchema,
    /** IANA time zone of the user, for example Asia/Tokyo. */
    timeZone: z.string().min(1).max(64),
    /** The chat before the question, oldest first. */
    history: z.array(AskHistoryMessageSchema),
    question: z.string().min(1).max(ASK_LIMITS.maxQuestionLength),
    /** The open note first, then the notes that the user tagged. "This note" means the first one. */
    notes: z.array(AskNoteSchema).max(ASK_LIMITS.maxNotes),
    /** Oldest first. Empty in the first request of an answer. */
    rounds: z.array(AskRoundSchema),
  })
  .strict();
export type AskRequest = z.output<typeof AskRequestSchema>;

export const AskEventSchema = z.discriminatedUnion('type', [
  /** The next piece of the answer, as Markdown. */
  z.object({ type: z.literal('text'), text: z.string() }).strip(),
  /**
   * The server reads a connected app now, for example "Google Calendar". It ends with the next `text`, or
   * with the last event.
   */
  z.object({ type: z.literal('activity'), name: z.string() }).strip(),
  z.object({ type: z.literal('ping') }).strip(),
  z
    .object({
      type: z.literal('done'),
      /** Of the full answer, the most important first. */
      sources: z.array(AskSourceSchema),
      /** Questions that the user can ask next. */
      suggestions: z.array(z.string()).optional(),
    })
    .strip(),
  z
    .object({
      type: z.literal('tool_calls'),
      calls: z.array(AskToolCallSchema),
      state: z.string(),
    })
    .strip(),
  /** `QUOTA_EXCEEDED` is the daily limit of the user. After any other code the user can ask again. */
  z.object({ type: z.literal('error'), error: ApiErrorDetailsSchema }).strip(),
]);
export type AskEvent = z.output<typeof AskEventSchema>;
