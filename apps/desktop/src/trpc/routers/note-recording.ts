import { SyncIdSchema } from "@amical/api-contracts/apps/v1";
import { observable } from "@trpc/server/observable";
import { app } from "electron";
import { Effect } from "effect";
import { z } from "zod";
import { isDesktopNotesEnabled } from "@/main/utils/feature-flags";
import { noteDisplayTitle } from "@/notes/title";
import NotesService from "@/services/notes-service";
import {
  NOTE_RECORDING_CHANGE_EVENTS,
  type ShownNoteRecording,
  type StartFailure,
} from "@/services/note-recording/service";
import { createRouter, procedure } from "../trpc";
import type { Context } from "../context";

/** Only for the development panel, so null in packaged builds. */
const getDevService = (ctx: Context) =>
  app.isPackaged ? null : ctx.services.noteRecordingService;

type StartResult =
  | { noteId: string; failure: null }
  | { noteId: null; failure: StartFailure };

const notStarted = (failure: StartFailure): StartResult => ({
  noteId: null,
  failure,
});

export const noteRecordingRouter = createRouter({
  status: procedure.query(({ ctx }) => getDevService(ctx)?.status() ?? null),

  // Now, then after each change of the flag. Not all computers can record.
  onAvailable: procedure.subscription(({ ctx }) =>
    observable<{ noteWindow: boolean; recording: boolean }>((emit) => {
      const { noteRecordingService, remoteConfigService } = ctx.services;
      const onChange = () =>
        emit.next({
          noteWindow: isDesktopNotesEnabled(remoteConfigService),
          recording: noteRecordingService?.isLocalEnabled() ?? false,
        });
      onChange();
      return remoteConfigService.onChange(onChange);
    }),
  ),

  // Without a note id, records into a new note.
  start: procedure
    .input(z.object({ noteId: SyncIdSchema.optional() }).optional())
    .mutation(async ({ ctx, input }): Promise<StartResult> => {
      const service = ctx.services.noteRecordingService;
      if (!service?.isLocalEnabled())
        return notStarted({ reason: "not_available" });
      const noteId =
        input?.noteId ?? (await NotesService.getInstance().createNote({})).id;
      return Effect.runPromise(
        service.start(noteId).pipe(
          Effect.as<StartResult>({ noteId, failure: null }),
          Effect.catchTag("NoteRecordingFailed", ({ failure }) =>
            Effect.succeed(notStarted(failure)),
          ),
        ),
      );
    }),

  // The user closed a notice about the recording of a note.
  closeNotice: procedure
    .input(
      z.object({
        noteId: SyncIdSchema,
        kind: z.enum([
          "no_system_audio",
          "system_audio_unavailable",
          "silent_microphone",
          "time_left",
          "stopped",
        ]),
      }),
    )
    .mutation(({ ctx, input: { noteId, kind } }) =>
      ctx.services.noteRecordingService?.closeNotice(noteId, kind),
    ),

  // The recording that runs, or that is being sent: now, then after each change.
  onChange: procedure.subscription(({ ctx }) =>
    observable<ShownNoteRecording | null>((emit) => {
      const service = ctx.services.noteRecordingService;
      if (!service) {
        emit.next(null);
        return;
      }
      const onChange = () => emit.next(service.shown());
      for (const event of NOTE_RECORDING_CHANGE_EVENTS)
        service.on(event, onChange);
      onChange();
      return () => {
        for (const event of NOTE_RECORDING_CHANGE_EVENTS)
          service.off(event, onChange);
      };
    }),
  ),

  // Read many times a second, only while a recording runs or finishes.
  view: procedure.query(
    ({ ctx }) => ctx.services.noteRecordingService?.view() ?? null,
  ),
  // For the label of the widget, which does not need the text of the note.
  noteTitle: procedure
    .input(z.object({ noteId: SyncIdSchema }))
    .query(async ({ input }) => {
      const note = await NotesService.getInstance().getNote(input.noteId);
      return note ? noteDisplayTitle(note) : "";
    }),
  pause: procedure.mutation(({ ctx }) =>
    ctx.services.noteRecordingService?.pause(),
  ),
  resume: procedure.mutation(({ ctx }) =>
    ctx.services.noteRecordingService?.resume(),
  ),
  stop: procedure.mutation(({ ctx }) =>
    Effect.runPromise(ctx.services.noteRecordingService?.stop() ?? Effect.void),
  ),
});
