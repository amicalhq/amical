import { app } from "electron";
import { Effect } from "effect";
import { settleExit } from "@/types/errors";
import type { NoteRecordingFailed } from "@/services/note-recording/service";
import { createRouter, procedure } from "../trpc";
import type { Context } from "../context";

/** Only for the development panel, so null in packaged builds. */
const getService = (ctx: Context) =>
  app.isPackaged ? null : ctx.services.noteRecordingService;

function requireService(ctx: Context) {
  const service = getService(ctx);
  if (!service) throw new Error("Note recording is not available.");
  return service;
}

const run = async (effect: Effect.Effect<void, NoteRecordingFailed>) =>
  settleExit(await Effect.runPromiseExit(effect));

export const noteRecordingRouter = createRouter({
  status: procedure.query(({ ctx }) => getService(ctx)?.status() ?? null),
  start: procedure.mutation(({ ctx }) => run(requireService(ctx).start())),
  stop: procedure.mutation(({ ctx }) => run(requireService(ctx).stop())),
});
