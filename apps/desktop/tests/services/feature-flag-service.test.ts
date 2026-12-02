import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    return { service, settingsService, seen };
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
});
