import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import {
  AppScopeTag,
  FeatureFlagServiceTag,
  PostHogClientTag,
  SettingsServiceTag,
  TelemetryServiceTag,
} from "../../src/main/runtime/tags";
import { FeatureFlagService } from "../../src/services/feature-flag-service";
import type { PostHogClient } from "../../src/services/posthog-client";
import type { SettingsService } from "../../src/services/settings-service";
import type { TelemetryService } from "../../src/services/telemetry-service";

describe("FeatureFlagService change listeners", () => {
  let scope: Scope.Closeable | null = null;

  afterEach(async () => {
    if (scope) await Effect.runPromise(Scope.close(scope, Exit.void));
    scope = null;
    vi.useRealTimers();
  });

  async function build(fetchResults: object[]) {
    const getAllFlagsAndPayloads = vi.fn();
    for (const result of fetchResults) {
      getAllFlagsAndPayloads.mockResolvedValueOnce(result);
    }
    const client = Object.assign(new EventEmitter(), {
      posthog: { getAllFlagsAndPayloads },
      distinctId: "machine-1",
      personProperties: {},
      systemInfo: null,
    }) as unknown as PostHogClient;
    // A fresh cache, so no fetch runs at startup.
    const settingsService = {
      getFeatureFlags: vi.fn(async () => ({
        flags: {},
        payloads: {},
        lastFetchedAt: new Date().toISOString(),
      })),
      getTelemetrySettings: vi.fn(async () => ({ enabled: true })),
      setFeatureFlags: vi.fn(async () => undefined),
    };
    const appScope = Effect.runSync(Scope.make());
    scope = appScope;
    const ctx = await Effect.runPromise(
      Layer.build(
        FeatureFlagService.Live.pipe(
          Layer.provide(Layer.succeed(PostHogClientTag, client)),
          Layer.provide(
            Layer.succeed(
              SettingsServiceTag,
              settingsService as unknown as SettingsService,
            ),
          ),
          Layer.provide(
            Layer.succeed(
              TelemetryServiceTag,
              new EventEmitter() as unknown as TelemetryService,
            ),
          ),
          Layer.provide(Layer.succeed(AppScopeTag, appScope)),
        ),
      ).pipe(Scope.provide(appScope)),
    );
    const service = Context.get(ctx, FeatureFlagServiceTag);
    const seen: unknown[] = [];
    service.onChange(() => seen.push(service.getAllFlags()));
    return { service, settingsService, seen, getAllFlagsAndPayloads };
  }

  it("notifies its listeners after each fetch, with the new flags in place", async () => {
    const { service, seen } = await build([
      { featureFlags: { "note-window": true }, featureFlagPayloads: {} },
    ]);

    await service.refresh();

    expect(seen).toEqual([{ "note-window": true }]);
  });

  it("keeps the current flags when a fetch fails", async () => {
    const { service, settingsService, seen } = await build([
      { featureFlags: { "note-window": true }, featureFlagPayloads: {} },
      // How the SDK reports a failed request.
      { featureFlags: {}, featureFlagPayloads: {} },
    ]);

    await service.refresh();
    await service.refresh();

    expect(service.getAllFlags()).toEqual({ "note-window": true });
    expect(seen).toHaveLength(1);
    expect(settingsService.setFeatureFlags).toHaveBeenCalledOnce();
  });

  it("fetches for a missing key only until a fetch succeeds", async () => {
    const { service, getAllFlagsAndPayloads } = await build([
      // How the SDK reports a failed request.
      { featureFlags: {}, featureFlagPayloads: {} },
      { featureFlags: { "note-window": true }, featureFlagPayloads: {} },
    ]);

    await service.getFlagWithPayload("deleted-flag");
    expect(getAllFlagsAndPayloads).toHaveBeenCalledTimes(1);

    // The failed fetch does not count: the next read fetches again.
    await service.getFlagWithPayload("deleted-flag");
    expect(getAllFlagsAndPayloads).toHaveBeenCalledTimes(2);

    await service.getFlagWithPayload("deleted-flag");
    expect(getAllFlagsAndPayloads).toHaveBeenCalledTimes(2);
  });

  it("fetches when the cache is a day old by the real clock, after sleep too", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const { getAllFlagsAndPayloads } = await build([
      { featureFlags: { "note-window": true }, featureFlagPayloads: {} },
    ]);

    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(getAllFlagsAndPayloads).not.toHaveBeenCalled();

    // A night asleep: the clock moves on, but timers do not count it.
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
    vi.advanceTimersByTime(60 * 60 * 1000);

    await vi.waitFor(() =>
      expect(getAllFlagsAndPayloads).toHaveBeenCalledOnce(),
    );
  });
});
