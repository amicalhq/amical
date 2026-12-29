import { describe, expect, it, vi } from "vite-plus/test";
import { featureFlagsRouter } from "../../src/trpc/routers/feature-flags";

describe("feature flags change subscription", () => {
  it("sends the flags at once and after each fetch, until unsubscribed", async () => {
    let flags: Record<string, boolean> = { "note-window": false };
    let fetched!: () => void;
    const off = vi.fn();
    const caller = featureFlagsRouter.createCaller({
      services: {
        featureFlagService: {
          getAllFlags: () => flags,
          getAllPayloads: () => ({}),
          onChange: (listener: () => void) => {
            fetched = listener;
            return off;
          },
        },
      },
    } as never);
    const states: unknown[] = [];
    const subscription = (await caller.onChange()).subscribe({
      next: (state) => states.push(state),
    });
    expect(states).toEqual([{ flags: { "note-window": false }, payloads: {} }]);

    flags = { "note-window": true };
    fetched();
    expect(states.at(-1)).toEqual({
      flags: { "note-window": true },
      payloads: {},
    });

    subscription.unsubscribe();
    expect(off).toHaveBeenCalledOnce();
  });
});
