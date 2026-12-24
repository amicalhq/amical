import { z } from 'zod';
import { ApiErrorDetailsSchema } from '../../error.js';
import {
  LowercaseUuidSchema,
  NoteIdSchema,
  NoteSkillIdSchema,
  NoteViewLanguageSchema,
  NoteViewResponsePayloadSchema,
  SyncVersionSchema,
} from './sync.js';

/**
 * Meeting notes: the recordings, transcripts and AI results of a note.
 *
 * GET  /apps/v1/notes/:noteId
 * GET  /apps/v1/notes/:noteId/recordings/:recordingId/transcript
 * POST /apps/v1/notes/:noteId/generations
 * GET  /apps/v1/notes/generations/:generationId
 *
 * These routes are on the notes API host (the host of the recording stream), not on the main
 * API host. Only the server writes these records. The server also writes the result of a run into
 * the note view (sync collection `note_view`) as a new document, so a client gets the text with its
 * normal pull.
 * Status, skill, origin, track and error values are open strings: a client must accept values that
 * it does not know. Clients must ignore unknown fields.
 *
 * Reads of a deleted note: GET /notes/:noteId answers `deleted: true` with empty lists. The
 * other routes answer 404 NOT_FOUND. The delete of a note deletes its recordings, transcripts, runs
 * and views for good: a note that comes back has none.
 */

export const NOTES_LIMITS = {
  defaultTranscriptPageLimit: 500,
  maxTranscriptPageLimit: 1000,
} as const;

const RecordingIdSchema = z
  .string()
  .regex(/^rec_[a-z][a-z0-9]{23}$/, 'must be "rec_" and a 24-character CUID2');
// Query values are decimal digits only: an empty value, signs, spaces, hex, exponents and
// repeated keys are rejected, never read as 0 or another number.
const queryInteger = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d{1,16}$/, 'must be a decimal integer')
    .transform(Number)
    .pipe(z.number().min(min).max(max));
const CursorQuerySchema = queryInteger(0, Number.MAX_SAFE_INTEGER);

export const NoteParamsSchema = z.object({ noteId: NoteIdSchema }).strict();
export type NoteParams = z.output<typeof NoteParamsSchema>;

export const NoteRecordingParamsSchema = z
  .object({ noteId: NoteIdSchema, recordingId: RecordingIdSchema })
  .strict();
export type NoteRecordingParams = z.output<typeof NoteRecordingParamsSchema>;

export const NoteGenerationParamsSchema = z.object({ generationId: LowercaseUuidSchema }).strict();
export type NoteGenerationParams = z.output<typeof NoteGenerationParamsSchema>;

/**
 * One AI run without its body. `recordingIds` are its inputs, in recording order: for an
 * automatic run, all recordings of the note with all audio stored; for a user run, all recordings
 * of the note with the text the server has.
 *
 * - `seq` orders the runs of a note: the latest result is the `ready` run with the highest
 *   `seq`.
 * - `status`: `running`, `ready`, `failed`, `empty` (the recordings have no text, for example only
 *   silence). `origin`: `auto` (asked for a finished recording) or `user` (Regenerate, another
 *   language). `triggerRecordingId` is the `recordingId` of the request of an `auto` run, else null.
 * - `error` of a `failed` run, else null. The user can try again.
 */
export const NoteGenerationHeadSchema = z
  .object({
    generationId: z.string(),
    noteId: z.string(),
    skillId: z.string(),
    language: z.string(),
    origin: z.string(),
    triggerRecordingId: z.string().nullable(),
    status: z.string(),
    seq: z.number(),
    readyAtMs: z.number().nullable(),
    error: ApiErrorDetailsSchema.nullable(),
    recordingIds: z.array(z.string()),
  })
  .strip();
export type NoteGenerationHead = z.output<typeof NoteGenerationHeadSchema>;

/** A run with its body. `body` and `suggestedTitle` are null until `ready`. */
export const NoteGenerationSchema = NoteGenerationHeadSchema.extend({
  body: NoteViewResponsePayloadSchema.shape.body.nullable(),
  // The AI title of the note. A note has one: every ready run carries the first title that a run of
  // the note made, or null if none has made one yet. The app sets it as the note title, with a
  // normal edit, while the note has its default title. It never replaces a title that the user set.
  suggestedTitle: z.string().nullable(),
}).strip();
export type NoteGeneration = z.output<typeof NoteGenerationSchema>;

/**
 * A recording of the note. `allAudioStored` is true when the server has stored all its audio.
 * `transcript.status` is `pending` while the text can still change, and `ready` when the
 * text of `transcript.rev` is final. A higher `rev` replaces a lower one. `autoRunSkillIds`
 * are the skills that already have an automatic run for this recording.
 */
export const NoteRecordingSchema = z
  .object({
    recordingId: z.string(),
    startedAtUnixMs: z.number(),
    durationMs: z.number().nullable(),
    tracks: z.array(z.string()),
    allAudioStored: z.boolean(),
    transcript: z.object({ status: z.string(), rev: z.number() }).strip(),
    autoRunSkillIds: z.array(z.string()),
  })
  .strip();
export type NoteRecording = z.output<typeof NoteRecordingSchema>;

/**
 * GET /apps/v1/notes/:noteId
 *
 * `recordings` in recording order. `generations` holds the latest `ready` run per skill and
 * language, the runs that are `running`, and the newest `failed` and `empty` run per skill.
 * A note with no recordings answers empty lists. Poll it only while the note is open or a
 * request is in flight, with backoff up to 60 s.
 */
export const NoteMeetingResponseSchema = z
  .object({
    noteId: z.string(),
    deleted: z.boolean(),
    recordings: z.array(NoteRecordingSchema),
    generations: z.array(NoteGenerationHeadSchema),
  })
  .strip();
export type NoteMeetingResponse = z.output<typeof NoteMeetingResponseSchema>;

/**
 * GET /apps/v1/notes/:noteId/recordings/:recordingId/transcript?rev&after&limit
 *
 * One page of segments with `seq > after`, in `seq` order. `rev` omitted = the current rev; a
 * rev that does not exist answers 404 NOT_FOUND. Keep the same `rev` for all pages. A page is
 * at most 256 KiB, so it can hold fewer than `limit` segments.
 */
export const NoteTranscriptQuerySchema = z
  .object({
    rev: CursorQuerySchema.optional(),
    after: CursorQuerySchema.default(0),
    limit: queryInteger(1, NOTES_LIMITS.maxTranscriptPageLimit).default(
      NOTES_LIMITS.defaultTranscriptPageLimit
    ),
  })
  .strict();
export type ParsedNoteTranscriptQuery = z.output<typeof NoteTranscriptQuerySchema>;
/** What a client puts in the query string. */
export type NoteTranscriptQuery = Partial<ParsedNoteTranscriptQuery>;

/** `track`: `mic` (this device's user) or `system` (the other people on the call). */
export const NoteTranscriptSegmentSchema = z
  .object({
    seq: z.number(),
    track: z.string(),
    startMs: z.number(),
    endMs: z.number(),
    text: z.string(),
    language: z.string().nullable(),
  })
  .strip();
export type NoteTranscriptSegment = z.output<typeof NoteTranscriptSegmentSchema>;

export const NoteTranscriptResponseSchema = z
  .object({
    recordingId: z.string(),
    rev: z.number(),
    status: z.string(),
    segments: z.array(NoteTranscriptSegmentSchema),
    cursor: z.number(),
    hasMore: z.boolean(),
  })
  .strip();
export type NoteTranscriptResponse = z.output<typeof NoteTranscriptResponseSchema>;

/**
 * POST /apps/v1/notes/:noteId/generations
 *
 * Asks for an AI run and waits for it for up to about 85 s. Answers 200 with the run when it
 * has ended (`ready`, `failed` or `empty`), and 202 while it is still `running`.
 *
 * - The run goes on when the connection closes. After a 202, a 5xx, a timeout or a network
 *   error, send the same request again (same body), with backoff up to 60 s. A repeat waits
 *   for the same run, and starts it again when it stopped on the server. Do the same for a
 *   `running` run that GET /notes/:noteId shows.
 * - With `recordingId`: the automatic run after that recording. Send it once
 *   `GET /notes/:noteId` shows the recording `allAudioStored` and the skill is not in its
 *   `autoRunSkillIds`: the recording device after Stop and at app start, and any device that
 *   opens the note. `language` = the note's current view language for this skill, else the
 *   device setting. The server waits until the live text of the recording is final (up to
 *   30 s) before it starts the run. There is one automatic run per note, skill and recording:
 *   a repeat answers that run, also with another `generationId` or other values, so use the
 *   `generationId` of the answer.
 * - Without `recordingId`: a run the user asked for (Regenerate, another language, a new view
 *   after a delete). `generationId` makes it idempotent: a repeat answers the same run; the same
 *   id with another skill or language answers 409 CONFLICT.
 * - The server writes the `ready` result into the note view if there is no view, or if the view
 *   has the unedited text of an earlier run in the same language. A view that the user deleted
 *   stays deleted.
 *   `replacesSyncVersion` lets a user run replace any
 *   view, also an edited or deleted one, or one that was made on a device: it is the `syncVersion`
 *   of the view that the user saw and agreed to replace. Send unsent edits first, then ask the
 *   user. The run keeps the value of its first request, so a repeat can leave it out.
 * - After the answer, pull. If the view does not have the `generationId` of a run with
 *   `replacesSyncVersion`, it changed in the meantime: ask the user again, with a new
 *   `generationId`. For any other run there is nothing to do: the view has a newer or an edited text.
 * - The server makes up to 3 tries. A `failed` run is final; to try again, ask for a user run
 *   with a new `generationId`. An `empty` run is final too.
 * - Errors: 400 INVALID_REQUEST is a client error (a recording without all audio stored or
 *   not of this note, a skill the server does not have); do not send it again unchanged.
 *   404 NOT_FOUND for a deleted note; 429 RATE_LIMIT_EXCEEDED.
 */
export const NoteGenerationCreateRequestSchema = z
  .object({
    generationId: LowercaseUuidSchema,
    skillId: NoteSkillIdSchema,
    language: NoteViewLanguageSchema,
    recordingId: RecordingIdSchema.optional(),
    replacesSyncVersion: SyncVersionSchema.optional(),
  })
  .strict()
  .refine(
    request => request.recordingId === undefined || request.replacesSyncVersion === undefined,
    'an automatic run does not take replacesSyncVersion'
  );
export type NoteGenerationCreateRequest = z.output<typeof NoteGenerationCreateRequestSchema>;
