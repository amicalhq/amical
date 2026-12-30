import { z } from 'zod';
import { NoteIdSchema } from './sync.js';

/**
 * The recordings of notes and their transcripts.
 *
 * GET  /apps/v1/recordings?noteId
 * GET  /apps/v1/recordings/:recordingId/transcript
 *
 * These routes are on the recordings API host (the host of the recording stream), not on the main
 * API host. Only the server writes these records.
 * Status and track values are open strings: a client must accept values that it does not know.
 * Clients must ignore unknown fields.
 *
 * Reads of a deleted note: GET /recordings answers `deleted: true` with an empty list. The transcript
 * route answers 404 NOT_FOUND. The delete of a note deletes its recordings and transcripts for good: a
 * note that comes back has none.
 */

export const RECORDINGS_LIMITS = {
  defaultTranscriptPageLimit: 500,
  maxTranscriptPageLimit: 1000,
} as const;

export const RecordingIdSchema = z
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

export const NoteRecordingsQuerySchema = z.object({ noteId: NoteIdSchema }).strict();
export type NoteRecordingsQuery = z.output<typeof NoteRecordingsQuerySchema>;

export const NoteRecordingParamsSchema = z.object({ recordingId: RecordingIdSchema }).strict();
export type NoteRecordingParams = z.output<typeof NoteRecordingParamsSchema>;

/**
 * A recording of the note. `allAudioStored` is true when the server has stored all its audio.
 * `transcript.status` is `pending` while the text can still change, and `ready` when the
 * text of `transcript.rev` is final. A higher `rev` replaces a lower one.
 */
export const NoteRecordingSchema = z
  .object({
    recordingId: z.string(),
    startedAtUnixMs: z.number(),
    durationMs: z.number().nullable(),
    tracks: z.array(z.string()),
    allAudioStored: z.boolean(),
    transcript: z.object({ status: z.string(), rev: z.number() }).strip(),
  })
  .strip();
export type NoteRecording = z.output<typeof NoteRecordingSchema>;

/**
 * GET /apps/v1/recordings?noteId
 *
 * `recordings` in recording order. A note with no recordings answers an empty list. Poll it only while
 * the note is open, with backoff up to 60 s.
 */
export const NoteRecordingsResponseSchema = z
  .object({
    noteId: z.string(),
    deleted: z.boolean(),
    recordings: z.array(NoteRecordingSchema),
  })
  .strip();
export type NoteRecordingsResponse = z.output<typeof NoteRecordingsResponseSchema>;

/**
 * GET /apps/v1/recordings/:recordingId/transcript?rev&after&limit
 *
 * One page of segments with `seq > after`, in `seq` order. `rev` omitted = the current rev; a
 * rev that does not exist answers 404 NOT_FOUND. Keep the same `rev` for all pages. A page is
 * at most 256 KiB, so it can hold fewer than `limit` segments.
 */
export const NoteTranscriptQuerySchema = z
  .object({
    rev: CursorQuerySchema.optional(),
    after: CursorQuerySchema.default(0),
    limit: queryInteger(1, RECORDINGS_LIMITS.maxTranscriptPageLimit).default(
      RECORDINGS_LIMITS.defaultTranscriptPageLimit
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
