import { EventEmitter } from "node:events";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import {
  AppScopeTag,
  AuthServiceTag,
  EarlyRefsTag,
  PostHogClientTag,
  SettingsServiceTag,
  TelemetryServiceTag,
} from "../../src/main/runtime/tags";
import {
  PostHogClient,
  SYSTEM_INFO_TIMEOUT_MS,
  type SystemInfo,
} from "../../src/services/posthog-client";
import { SYSTEM_INFO } from "../helpers/fixtures";
import { TelemetryService } from "../../src/services/telemetry-service";
import { FeatureFlagService } from "../../src/services/feature-flag-service";
import type { AuthService } from "../../src/services/auth-service";
import type { SettingsService } from "../../src/services/settings-service";

/**
 * Startup does not wait for the system info. Captures made before it is in
 * are sent at once, without it. These tests use the real PostHogClient and
 * TelemetryService over the mocked SDK.
 */

function spyOnMethod(target: object, method: string) {
  return vi.spyOn(
    target as Record<string, (...args: never[]) => unknown>,
    method,
  );
}

let scope: Scope.Closeable | null = null;

afterEach(async () => {
  if (scope) await Effect.runPromise(Scope.close(scope, Exit.void));
  scope = null;
});

describe("system info at startup", () => {
  let collected: PromiseWithResolvers<SystemInfo>;

  beforeEach(() => {
    collected = Promise.withResolvers<SystemInfo>();
    spyOnMethod(PostHogClient.prototype, "collectSystemInfo").mockReturnValue(
      collected.promise,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function build(telemetry: { enabled?: boolean } = { enabled: true }) {
    const settingsService = {
      getTelemetrySettings: vi.fn(async () => telemetry),
      getAllSettings: vi.fn(async () => ({})),
      setTelemetrySettings: vi.fn(async () => undefined),
    } as unknown as SettingsService;
    const appScope = Effect.runSync(Scope.make());
    scope = appScope;
    const ctx = await Effect.runPromise(
      Layer.build(
        TelemetryService.Live.pipe(
          Layer.provideMerge(PostHogClient.Live),
          Layer.provide(Layer.succeed(SettingsServiceTag, settingsService)),
          Layer.provide(Layer.succeed(EarlyRefsTag, {})),
          Layer.provide(
            Layer.succeed(
              AuthServiceTag,
              new EventEmitter() as unknown as AuthService,
            ),
          ),
          Layer.provide(Layer.succeed(AppScopeTag, appScope)),
        ),
      ).pipe(Scope.provide(appScope)),
    );
    const client = Context.get(ctx, PostHogClientTag);
    return {
      posthog: vi.mocked(client.posthog!),
      telemetry: Context.get(ctx, TelemetryServiceTag),
    };
  }

  it("sends captures at once without the system info until it is in", async () => {
    const { posthog, telemetry } = await build();

    telemetry.trackAppLaunch();
    expect(posthog.capture).toHaveBeenCalledOnce();
    expect(posthog.capture.mock.lastCall![0].properties).not.toHaveProperty(
      "system_info",
    );

    collected.resolve(SYSTEM_INFO);
    await collected.promise;
    telemetry.trackAppLaunch();

    expect(posthog.capture).toHaveBeenLastCalledWith(
      expect.objectContaining({
        properties: expect.objectContaining({ system_info: SYSTEM_INFO }),
      }),
    );
  });

  it("adds the system info to events held for consent when they are sent", async () => {
    const { posthog, telemetry } = await build({});
    telemetry.trackAppLaunch();

    collected.resolve(SYSTEM_INFO);
    await collected.promise;
    await telemetry.optIn();

    expect(posthog.capture).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        event: "app_launch",
        timestamp: expect.any(Date),
        properties: expect.objectContaining({ system_info: SYSTEM_INFO }),
      }),
    );
  });

  it("reports a timeout and still uses values that come later", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { posthog, telemetry } = await build();

    vi.advanceTimersByTime(SYSTEM_INFO_TIMEOUT_MS);

    expect(posthog.capture).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        event: "system_info_timeout",
        properties: expect.objectContaining({
          timeout_ms: SYSTEM_INFO_TIMEOUT_MS,
        }),
      }),
    );

    collected.resolve(SYSTEM_INFO);
    await collected.promise;
    telemetry.trackAppLaunch();
    expect(posthog.capture).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: "app_launch",
        properties: expect.objectContaining({ system_info: SYSTEM_INFO }),
      }),
    );
  });

  it("reports a collection that finished but took long", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T10:00:00.000Z"));
    const { posthog } = await build();

    vi.setSystemTime(new Date("2026-03-01T10:00:45.000Z"));
    collected.resolve(SYSTEM_INFO);
    await collected.promise;

    expect(posthog.capture).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        event: "system_info_slow",
        properties: expect.objectContaining({
          duration_ms: 45_000,
          system_info: SYSTEM_INFO,
        }),
      }),
    );
  });
});

describe("feature flag refresh", () => {
  it("fetches once more with the system info after a fetch without it", async () => {
    const firstFetch = Promise.withResolvers<{
      featureFlags: Record<string, boolean>;
      featureFlagPayloads: Record<string, unknown>;
    }>();
    const posthog = {
      getAllFlagsAndPayloads: vi
        .fn()
        .mockReturnValueOnce(firstFetch.promise)
        .mockResolvedValue({ featureFlags: {}, featureFlagPayloads: {} }),
    };
    let systemInfo: SystemInfo | null = null;
    const client = Object.defineProperties(new EventEmitter(), {
      posthog: { value: posthog },
      distinctId: { value: "machine-1" },
      systemInfo: { get: () => systemInfo },
      personProperties: {
        get: () => (systemInfo ? { os_platform: systemInfo.os_platform } : {}),
      },
    }) as unknown as PostHogClient;
    // A stale cache, so the startup refresh runs at once.
    const settingsService = {
      getFeatureFlags: vi.fn(async () => ({
        flags: {},
        payloads: {},
        lastFetchedAt: "2026-01-01T00:00:00.000Z",
      })),
      getTelemetrySettings: vi.fn(async () => ({ enabled: true })),
      setFeatureFlags: vi.fn(async () => undefined),
    } as unknown as SettingsService;
    const appScope = Effect.runSync(Scope.make());
    scope = appScope;
    await Effect.runPromise(
      Layer.build(
        FeatureFlagService.Live.pipe(
          Layer.provide(Layer.succeed(PostHogClientTag, client)),
          Layer.provide(Layer.succeed(SettingsServiceTag, settingsService)),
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
    await vi.waitFor(() =>
      expect(posthog.getAllFlagsAndPayloads).toHaveBeenCalledOnce(),
    );

    // The values come in while the first fetch is still running.
    systemInfo = SYSTEM_INFO;
    client.emit("system-info-collected", SYSTEM_INFO);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(posthog.getAllFlagsAndPayloads).toHaveBeenCalledOnce();

    firstFetch.resolve({ featureFlags: {}, featureFlagPayloads: {} });
    await vi.waitFor(() =>
      expect(posthog.getAllFlagsAndPayloads).toHaveBeenCalledTimes(2),
    );
    expect(posthog.getAllFlagsAndPayloads).toHaveBeenLastCalledWith(
      "machine-1",
      { personProperties: { os_platform: "darwin" } },
    );
  });
});
