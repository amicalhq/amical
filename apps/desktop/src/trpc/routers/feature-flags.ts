import { observable } from "@trpc/server/observable";
import { z } from "zod";
import { createRouter, procedure } from "../trpc";

export const featureFlagsRouter = createRouter({
  getAll: procedure.query(({ ctx }) => {
    const featureFlagService = ctx.services.featureFlagService;
    return {
      flags: featureFlagService.getAllFlags(),
      payloads: featureFlagService.getAllPayloads(),
    };
  }),

  getFlag: procedure
    .input(z.object({ key: z.string() }))
    .query(async ({ input, ctx }) => {
      const featureFlagService = ctx.services.featureFlagService;
      return featureFlagService.getFlagWithPayload(input.key);
    }),

  // Sends the flags now and after each fetch, so open windows keep the
  // values the main process has.
  onChange: procedure.subscription(({ ctx }) => {
    const featureFlagService = ctx.services.featureFlagService;
    const getState = () => ({
      flags: featureFlagService.getAllFlags(),
      payloads: featureFlagService.getAllPayloads(),
    });
    return observable<ReturnType<typeof getState>>((emit) => {
      const unsubscribe = featureFlagService.onChange(() =>
        emit.next(getState()),
      );
      emit.next(getState());
      return unsubscribe;
    });
  }),

  refresh: procedure.mutation(async ({ ctx }) => {
    const featureFlagService = ctx.services.featureFlagService;
    await featureFlagService.refresh();
    return {
      flags: featureFlagService.getAllFlags(),
      payloads: featureFlagService.getAllPayloads(),
    };
  }),
});
