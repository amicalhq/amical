import { z } from 'zod';
import { ApiErrorDetailsSchema } from '../../error.js';
import { RecordingIdSchema } from './recordings.js';
import {
  LowercaseUuidSchema,
  NoteIdSchema,
  NoteSkillIdSchema,
  NoteViewLanguageSchema,
  NoteViewResponsePayloadSchema,
  SyncVersionSchema,
} from './sync.js';

/**
 * Skills: AI jobs on a note, for example its summary.
 *
 * POST /apps/v1/skills/:skillId/run
 *
 * Starts a run and answers at once: 202 while the run is `running`, and 200 when it has ended (`ready`,
 * `failed` or `empty`). The server writes the result into the note view (sync collection `note_view`) as
 * a new document, so a client gets the text with its normal pull.
 *
 * - After a 202, send the same request again (same body) after `retryAfterMs`. The run goes on without
 *   the client. After a 5xx, a timeout or a network error do the same, with backoff up to 60 s. A repeat
 *   answers the same run, and starts it again when it stopped on the server.
 * - With `recordingId`: the automatic run after that recording. The device that recorded sends it once
 *   the server has all audio of the recording and no run on this device has read it. `language` = the
 *   note's current view language for this skill, else the device setting. The run waits until the live
 *   text of the recording is final (up to 30 s). There is one automatic run per note, skill and
 *   recording: a repeat answers that run, also with another `generationId` or other values, so use the
 *   `generationId` of the answer.
 * - Without `recordingId`: a run the user asked for (Regenerate, another language, a new view after a
 *   delete). `generationId` makes it idempotent: a repeat answers the same run; the same id with another
 *   note, skill or language answers 409 CONFLICT.
 * - The server writes the `ready` result into the note view if there is no view, or if the view has the
 *   unedited text of an earlier run in the same language. A view that the user deleted stays deleted.
 *   `replacesSyncVersion` lets a user run replace any view, also an edited or deleted one, or one that
 *   was made on a device: it is the `syncVersion` of the view that the user saw and agreed to replace.
 *   Send unsent edits first, then ask the user. The run keeps the value of its first request, so a
 *   repeat can leave it out.
 * - After a `ready` answer, pull. If the view does not have the `generationId` of a run with
 *   `replacesSyncVersion`, it changed in the meantime: ask the user again, with a new `generationId`.
 *   For any other run there is nothing to do: the view has a newer or an edited text.
 * - The server makes up to 3 tries. A `failed` run is final; to try again, ask for a user run with a new
 *   `generationId`. An `empty` run is final too.
 * - Errors: 400 INVALID_REQUEST is a client error (a recording without all audio stored or not of this
 *   note, a skill the server does not have); do not send it again unchanged. 403 FORBIDDEN when this
 *   user cannot run skills; 404 NOT_FOUND for a deleted note; 429 RATE_LIMIT_EXCEEDED.
 *
 * Status, skill and error values are open strings: a client must accept values that it does not know,
 * and wait for a run with a status that it does not know. Clients must ignore unknown fields.
 */

export const SkillRunParamsSchema = z.object({ skillId: NoteSkillIdSchema }).strict();
export type SkillRunParams = z.output<typeof SkillRunParamsSchema>;

export const SkillRunRequestSchema = z
  .object({
    generationId: LowercaseUuidSchema,
    noteId: NoteIdSchema,
    language: NoteViewLanguageSchema,
    recordingId: RecordingIdSchema.optional(),
    replacesSyncVersion: SyncVersionSchema.optional(),
  })
  .strict()
  .refine(
    request => request.recordingId === undefined || request.replacesSyncVersion === undefined,
    'an automatic run does not take replacesSyncVersion'
  );
export type SkillRunRequest = z.output<typeof SkillRunRequestSchema>;

export const SkillRunSchema = z
  .object({
    generationId: z.string(),
    noteId: z.string(),
    skillId: z.string(),
    language: z.string(),
    /** `running`, `ready`, `failed`, or `empty` (there is no text to read, for example only silence). */
    status: z.string(),
    /** When to send the request again, while the run is `running`. Else null. */
    retryAfterMs: z.number().nullable(),
    /** Of a `failed` run, else null. The user can try again. */
    error: ApiErrorDetailsSchema.nullable(),
    /** Null until `ready`. */
    body: NoteViewResponsePayloadSchema.shape.body.nullable(),
    /**
     * The AI title of the note, null until `ready`. A note has one: every ready run carries the first
     * title that a run of the note made, or null if none has made one yet. The app sets it as the note
     * title, with a normal edit, while the note has its default title. It never replaces a title that
     * the user set.
     */
    suggestedTitle: z.string().nullable(),
  })
  .strip();
export type SkillRun = z.output<typeof SkillRunSchema>;
