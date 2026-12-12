import { app } from "electron";
import { Effect } from "effect";
import { settleExit } from "@/types/errors";
import type { NoteRecordingFailed } from "@/services/note-recording/service";
import { createRouter, procedure } from "../trpc";
import type { Context } from "../context";

/** Only for the development panel, so null in packaged builds. */
const getDevService = (ctx: Context) =>
  app.isPackaged ? null : ctx.services.noteRecordingService;

const run = async (effect: Effect.Effect<void, NoteRecordingFailed>) =>
  settleExit(await Effect.runPromiseExit(effect));

export const noteRecordingRouter = createRouter({
  status: procedure.query(({ ctx }) => getDevService(ctx)?.status() ?? null),
  start: procedure.mutation(({ ctx }) => {
    const service = getDevService(ctx);
    if (!service) throw new Error("Note recording is not available.");
    return run(service.start());
  }),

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
