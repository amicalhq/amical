import { SyncIdSchema } from "@amical/api-contracts/apps/v1";
import { observable } from "@trpc/server/observable";
import { app } from "electron";
import { Effect } from "effect";
import { z } from "zod";
import { settleExit } from "@/types/errors";
import NotesService from "@/services/notes-service";
import type {
  NoteRecordingFailed,
  NoteRecordingRef,
} from "@/services/note-recording/service";
import { createRouter, procedure } from "../trpc";
import type { Context } from "../context";

/** Only for the development panel, so null in packaged builds. */
const getDevService = (ctx: Context) =>
  app.isPackaged ? null : ctx.services.noteRecordingService;

const run = async (effect: Effect.Effect<void, NoteRecordingFailed>) =>
  settleExit(await Effect.runPromiseExit(effect));

const CHANGE_EVENTS = [
  "recording-started",
  "capture-ended",
  "recording-removed",
] as const;

export const noteRecordingRouter = createRouter({
  status: procedure.query(({ ctx }) => getDevService(ctx)?.status() ?? null),

  availability: procedure.query(({ ctx }) => ({
    available: ctx.services.noteRecordingService?.isLocalEnabled() ?? false,
  })),

  // Without a note id, records into a new note.
  start: procedure
    .input(z.object({ noteId: SyncIdSchema.optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const service = ctx.services.noteRecordingService;
      if (!service?.isLocalEnabled()) {
        throw new Error("Note recording is not available.");
      }
      const noteId =
        input?.noteId ?? (await NotesService.getInstance().createNote({})).id;
      await run(service.start(noteId));
      return { noteId };
    }),

  // The recording whose capture runs: now, then after each change.
  onChange: procedure.subscription(({ ctx }) =>
    observable<NoteRecordingRef | null>((emit) => {
      const service = ctx.services.noteRecordingService;
      if (!service) {
        emit.next(null);
        return;
      }
      const onChange = () => emit.next(service.current());
      for (const event of CHANGE_EVENTS) service.on(event, onChange);
      onChange();
      return () => {
        for (const event of CHANGE_EVENTS) service.off(event, onChange);
      };
    }),
  ),

  // For the recording window, which exists only while a recording does.
  view: procedure.query(
    ({ ctx }) => ctx.services.noteRecordingService?.view() ?? null,
  ),
  pause: procedure.mutation(({ ctx }) =>
    ctx.services.noteRecordingService?.pause(),
  ),
  resume: procedure.mutation(({ ctx }) =>
    ctx.services.noteRecordingService?.resume(),
  ),
  stop: procedure.mutation(({ ctx }) =>
    run(ctx.services.noteRecordingService?.stop() ?? Effect.void),
  ),
});
