import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Cause, Context, Effect, Exit, Scope } from "effect";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { setTestDatabase } from "../setup";

// Deterministic platform gate: the graph under test always builds the bridge.
vi.mock("../../src/utils/platform", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return { ...actual, isMacOS: () => true, isWindows: () => false };
});

// Spawn-less NativeBridge: the real constructor spawns the native helper
// process (native-bridge-service.ts:262). The fake keeps the EventEmitter
// surface plus the methods ShortcutManager/RecordingLifecycle call.
vi.mock("../../src/services/platform/native-bridge-service", async () => {
  // Imported inside the factory: vi.mock factories are hoisted above the
  // file's imports, so a top-level EventEmitter binding would be in TDZ here.
  const { EventEmitter } = await import("node:events");
  class NativeBridge extends EventEmitter {
    setShortcuts = vi.fn().mockResolvedValue(undefined);
    setAllowInjectedKeys = vi.fn().mockResolvedValue(undefined);
    recheckPressedKeys = vi.fn().mockResolvedValue(undefined);
    setDraftEnterCapture = vi.fn().mockResolvedValue(undefined);
    getAccessibilityContext = vi.fn().mockResolvedValue(null);
    call = vi.fn().mockResolvedValue(undefined);
    stopHelper = vi.fn();
  }
  return { NativeBridge };
});

import {
  buildAppServices,
  closeAppScope,
} from "../../src/main/runtime/app-runtime";
import {
  SettingsServiceTag,
  HistoryCleanupServiceTag,
  AuthServiceTag,
  SettingsSyncServiceTag,
  ActivityReportingServiceTag,
  PostHogClientTag,
  TelemetryServiceTag,
  FeatureFlagServiceTag,
  RemoteConfigServiceTag,
  ModelServiceTag,
  OnboardingServiceTag,
  PermissionGuideServiceTag,
  NativeBridgeTag,
  VadServiceTag,
  TranscriptionServiceTag,
  RecordingLifecycleTag,
  ShortcutManagerTag,
  AutoUpdaterServiceTag,
  TrpcHandlerTag,
  WindowManagerTag,
  ServicesBundleTag,
  type AppServices,
} from "../../src/main/runtime/tags";
import type { EarlyServiceRefs } from "../../src/main/managers/service-manager";
import { PostHogClient } from "../../src/services/posthog-client";
import { TelemetryService } from "../../src/services/telemetry-service";
import { FeatureFlagService } from "../../src/services/feature-flag-service";
import { RemoteConfigService } from "../../src/services/remote-config-service";
import { TranscriptionService } from "../../src/services/transcription-service";
import { WhisperProvider } from "../../src/pipeline/providers/transcription/whisper-provider";
import { ModelService } from "../../src/services/model-service";
import { ActivityReportingService } from "../../src/services/activity-reporting-service";
import { SettingsSyncService } from "../../src/services/settings-sync-service";
import { ShortcutManager } from "../../src/main/managers/shortcut-manager";
import { WorkerCrashed, WorkerInitFailed } from "../../src/types/errors";

// vi.spyOn's Classes<Required<T>> key filter resolves to never for these
// service classes; the spy itself is sound (method lookup happens at call
// time inside the finalizer closures), so type through a narrow shape.
function spyOnMethod(target: object, method: string) {
  return vi.spyOn(
    target as Record<string, (...args: never[]) => unknown>,
    method,
  );
}

describe("app layer graph (pre-cutover)", () => {
  let testDb: TestDatabase;
  let builtCtx: Context.Context<AppServices> | null = null;
  let openScope: Scope.Closeable | null = null;
  let earlyRefs: EarlyServiceRefs;
  let earlyRefWrites: [string, unknown][];

  beforeEach(async () => {
    testDb = await createTestDatabase();
    setTestDatabase(testDb.db);
    builtCtx = null;
    // Write-tracking record: the graph's only write-side channel is the
    // early-ref record (EarlyRefsTag); the Proxy records each acquire's
    // write so memoization can assert single construction.
    earlyRefWrites = [];
    earlyRefs = new Proxy({} as EarlyServiceRefs, {
      set(target, key, value) {
        earlyRefWrites.push([String(key), value]);
        return Reflect.set(target, key, value);
      },
    });
  });

  afterEach(async () => {
    if (openScope) {
      await closeAppScope(openScope);
      openScope = null;
    }
    await testDb.close();
    vi.restoreAllMocks();
  });

  async function build() {
    const { scope, exit } = await buildAppServices(earlyRefs);
    openScope = scope;
    if (Exit.isSuccess(exit)) {
      builtCtx = exit.value;
    }
    return exit;
  }

  function earlyRefCalls() {
    return earlyRefWrites;
  }

  it("builds the full graph and every tag resolves", async () => {
    const exit = await build();

    expect(Exit.isSuccess(exit)).toBe(true);
    const ctx = builtCtx!;

    expect(Context.get(ctx, SettingsServiceTag)).toBeTruthy();
    expect(Context.get(ctx, HistoryCleanupServiceTag)).toBeTruthy();
    expect(Context.get(ctx, AuthServiceTag)).toBeTruthy();
    expect(Context.get(ctx, SettingsSyncServiceTag)).toBeTruthy();
    expect(Context.get(ctx, ActivityReportingServiceTag)).toBeTruthy();
    expect(Context.get(ctx, PostHogClientTag)).toBeTruthy();
    expect(Context.get(ctx, TelemetryServiceTag)).toBeTruthy();
    expect(Context.get(ctx, FeatureFlagServiceTag)).toBeTruthy();
    expect(Context.get(ctx, RemoteConfigServiceTag)).toBeTruthy();
    expect(Context.get(ctx, ModelServiceTag)).toBeTruthy();
    expect(Context.get(ctx, OnboardingServiceTag)).toBeTruthy();
    // Platform gate mocked to macOS, so the bridge must exist…
    expect(Context.get(ctx, NativeBridgeTag)).toBeTruthy();
    expect(Context.get(ctx, VadServiceTag)).toBeTruthy();
    // …and transcription init succeeds under the global mocks (non-null).
    expect(Context.get(ctx, TranscriptionServiceTag)).toBeTruthy();
    expect(Context.get(ctx, RecordingLifecycleTag)).toBeTruthy();
    expect(Context.get(ctx, ShortcutManagerTag)).toBeTruthy();
    expect(Context.get(ctx, AutoUpdaterServiceTag)).toBeTruthy();
    // Knot 1: the tRPC handler and WindowManager are graph services.
    expect(Context.get(ctx, TrpcHandlerTag)).toBeTruthy();
    expect(Context.get(ctx, WindowManagerTag)).toBeTruthy();
    // The summary node holds the SAME instance the tag exposes, for EVERY
    // ServiceMap field — a duplicated Live or Layer.fresh in a future
    // composition edit would hand the bundle (and thus every tRPC request)
    // a different instance than the graph's.
    const bundle = Context.get(ctx, ServicesBundleTag);
    const bundlePairs = [
      ["posthogClient", PostHogClientTag],
      ["telemetryService", TelemetryServiceTag],
      ["featureFlagService", FeatureFlagServiceTag],
      ["remoteConfigService", RemoteConfigServiceTag],
      ["modelService", ModelServiceTag],
      ["transcriptionService", TranscriptionServiceTag],
      ["settingsService", SettingsServiceTag],
      ["authService", AuthServiceTag],
      ["settingsSyncService", SettingsSyncServiceTag],
      ["vadService", VadServiceTag],
      ["nativeBridge", NativeBridgeTag],
      ["autoUpdaterService", AutoUpdaterServiceTag],
      ["recordingLifecycle", RecordingLifecycleTag],
      ["shortcutManager", ShortcutManagerTag],
      ["windowManager", WindowManagerTag],
      ["onboardingService", OnboardingServiceTag],
      ["permissionGuideService", PermissionGuideServiceTag],
    ] as const;
    for (const [field, tag] of bundlePairs) {
      expect(bundle[field]).toBe(Context.get(ctx, tag as never));
    }
  });

  it("builds each service exactly once (layer memoization)", async () => {
    await build();
    const ctx = builtCtx!;

    // Single acquire per early-ref service: the acquire is the only writer
    // of the early-ref record, so a re-built layer would write twice — and
    // the written instance must be the one the tag exposes.
    for (const [name, tag] of [
      ["settingsService", SettingsServiceTag],
      ["telemetryService", TelemetryServiceTag],
      ["onboardingService", OnboardingServiceTag],
    ] as const) {
      const calls = earlyRefCalls().filter(([n]) => n === name);
      expect(calls).toHaveLength(1);
      expect(calls[0][1]).toBe(Context.get(ctx, tag as never));
    }

    // Cross-dependent identity: dependents captured the SAME instances the
    // tags expose (a layer rebuilt per dependent would hand out a different
    // one). Field names from telemetry-service.ts:54 and
    // transcription-service.ts:89,93.
    const settings = Context.get(ctx, SettingsServiceTag);
    const telemetry = Context.get(ctx, TelemetryServiceTag) as unknown as {
      settingsService: unknown;
    };
    expect(telemetry.settingsService).toBe(settings);
    const transcription = Context.get(
      ctx,
      TranscriptionServiceTag,
    ) as unknown as { settingsService: unknown; telemetryService: unknown };
    expect(transcription.settingsService).toBe(settings);
    expect(transcription.telemetryService).toBe(
      Context.get(ctx, TelemetryServiceTag),
    );
  });

  it("registers early refs for the crash-path accessors", async () => {
    await build();

    const names = earlyRefCalls().map(([name]) => name);
    expect(names).toContain("settingsService");
    expect(names).toContain("telemetryService");
    expect(names).toContain("onboardingService");
  });

  it("locks the teardown order: dependents release before dependencies", async () => {
    await build();
    const ctx = builtCtx!;

    const spies = {
      shortcutCleanup: spyOnMethod(
        Context.get(ctx, ShortcutManagerTag),
        "cleanup",
      ),
      recordingDispose: spyOnMethod(
        Context.get(ctx, RecordingLifecycleTag),
        "dispose",
      ),
      stopHelper: spyOnMethod(Context.get(ctx, NativeBridgeTag)!, "stopHelper"),
      transcriptionDispose: spyOnMethod(
        Context.get(ctx, TranscriptionServiceTag)!,
        "dispose",
      ),
      modelCleanup: spyOnMethod(Context.get(ctx, ModelServiceTag), "cleanup"),
      vadDispose: spyOnMethod(Context.get(ctx, VadServiceTag), "dispose"),
      historyCleanup: spyOnMethod(
        Context.get(ctx, HistoryCleanupServiceTag),
        "cleanup",
      ),
      autoUpdaterCleanup: spyOnMethod(
        Context.get(ctx, AutoUpdaterServiceTag),
        "cleanup",
      ),
      featureFlagShutdown: spyOnMethod(
        Context.get(ctx, FeatureFlagServiceTag),
        "shutdown",
      ),
      remoteConfigShutdown: spyOnMethod(
        Context.get(ctx, RemoteConfigServiceTag),
        "shutdown",
      ),
      posthogShutdown: spyOnMethod(
        Context.get(ctx, PostHogClientTag),
        "shutdown",
      ),
    };

    const scope = openScope!;
    openScope = null;
    await closeAppScope(scope);

    // Every finalizer ran exactly once — all ten registered releases.
    for (const spy of Object.values(spies)) {
      expect(spy).toHaveBeenCalledTimes(1);
    }

    const order = (spy: ReturnType<typeof spyOnMethod>) =>
      spy.mock.invocationCallOrder[0];

    // Semantic teardown constraints, previously comment-enforced in the old
    // hand-ordered cleanup():
    // shortcuts stop firing before the recording drain…
    expect(order(spies.shortcutCleanup)).toBeLessThan(
      order(spies.recordingDispose),
    );
    // …the drain completes before the native helper is killed…
    expect(order(spies.recordingDispose)).toBeLessThan(order(spies.stopHelper));
    // …the transcription dispose (step 5) sits between the drain and the
    // helper kill…
    expect(order(spies.recordingDispose)).toBeLessThan(
      order(spies.transcriptionDispose),
    );
    expect(order(spies.transcriptionDispose)).toBeLessThan(
      order(spies.stopHelper),
    );
    // …the drain also precedes the model/VAD teardown it may still use…
    expect(order(spies.recordingDispose)).toBeLessThan(
      order(spies.modelCleanup),
    );
    expect(order(spies.recordingDispose)).toBeLessThan(order(spies.vadDispose));
    // …and PostHog flushes last among the capturing services.
    expect(order(spies.featureFlagShutdown)).toBeLessThan(
      order(spies.posthogShutdown),
    );
    expect(order(spies.remoteConfigShutdown)).toBeLessThan(
      order(spies.posthogShutdown),
    );
    expect(order(spies.stopHelper)).toBeLessThan(order(spies.posthogShutdown));
  });

  it("finishes startup while the system info is still pending", async () => {
    // Collection that never ends, like the slow system queries on some PCs.
    spyOnMethod(PostHogClient.prototype, "collectSystemInfo").mockReturnValue(
      new Promise(() => {}),
    );

    const exit = await build();

    expect(Exit.isSuccess(exit)).toBe(true);
    const client = Context.get(builtCtx!, PostHogClientTag);
    expect(client.systemInfo).toBeNull();
    expect(Context.get(builtCtx!, WindowManagerTag)).toBeTruthy();
  });

  it("holds the partial graph alive on a failed build (no rollback)", async () => {
    // Force a late-layer failure: shortcut init rejects after the rest of the
    // graph (spine, mid-tier, recording) has been acquired.
    spyOnMethod(ShortcutManager.prototype, "initialize").mockImplementation(
      () => Promise.reject(new Error("boot boom")),
    );
    const posthogShutdown = spyOnMethod(PostHogClient.prototype, "shutdown");
    const featureFlagShutdown = spyOnMethod(
      FeatureFlagService.prototype,
      "shutdown",
    );
    const remoteConfigShutdown = spyOnMethod(
      RemoteConfigService.prototype,
      "shutdown",
    );

    const exit = await build();
    expect(Exit.isFailure(exit)).toBe(true);

    // The crash-path contract: NOTHING rolled back — PostHog must still be
    // alive so captureExceptionImmediateAndShutdown can flush after the
    // failure (Layer.build's transactional rollback is defeated by
    // registering finalizers on the app scope; this pins that).
    expect(posthogShutdown).not.toHaveBeenCalled();
    expect(featureFlagShutdown).not.toHaveBeenCalled();
    expect(remoteConfigShutdown).not.toHaveBeenCalled();

    // Early refs registered before the failure — app.ts's crash telemetry
    // reads getTelemetryService() off these.
    const names = earlyRefCalls().map(([name]) => name);
    expect(names).toContain("settingsService");
    expect(names).toContain("telemetryService");

    // cleanup() then releases the partial graph, each finalizer exactly once.
    const scope = openScope!;
    openScope = null;
    await closeAppScope(scope);
    expect(posthogShutdown).toHaveBeenCalledTimes(1);
    expect(featureFlagShutdown).toHaveBeenCalledTimes(1);
    expect(remoteConfigShutdown).toHaveBeenCalledTimes(1);

    // Idempotence: closing an already-closed scope runs nothing again.
    await closeAppScope(scope);
    expect(posthogShutdown).toHaveBeenCalledTimes(1);
  });

  it("waits for an in-flight initializer when a sibling fails and retains both releases", async () => {
    let finishModel!: () => void;
    let modelStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      modelStarted = resolve;
    });
    spyOnMethod(ModelService.prototype, "initialize").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishModel = resolve;
          modelStarted();
        }),
    );
    const failFeatureFlag = spyOnMethod(
      FeatureFlagService.prototype,
      "initialize",
    ).mockImplementation(async () => {
      await started;
      throw new Error("sibling init failed");
    });
    const modelCleanup = spyOnMethod(ModelService.prototype, "cleanup");
    const featureFlagShutdown = spyOnMethod(
      FeatureFlagService.prototype,
      "shutdown",
    );
    const posthogShutdown = spyOnMethod(PostHogClient.prototype, "shutdown");
    let settled = false;
    const building = build().then((exit) => {
      settled = true;
      return exit;
    });
    await started;
    await vi.waitFor(() => expect(failFeatureFlag).toHaveBeenCalledOnce());
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(modelCleanup).not.toHaveBeenCalled();
    expect(posthogShutdown).not.toHaveBeenCalled();

    finishModel();
    expect(Exit.isFailure(await building)).toBe(true);
    expect(featureFlagShutdown).not.toHaveBeenCalled();
    expect(modelCleanup).not.toHaveBeenCalled();
    expect(posthogShutdown).not.toHaveBeenCalled();

    await closeAppScope(openScope!);
    openScope = null;
    expect(featureFlagShutdown).toHaveBeenCalledOnce();
    expect(modelCleanup).toHaveBeenCalledOnce();
    expect(posthogShutdown).toHaveBeenCalledOnce();
  });

  it.each([
    { name: "ActivityReportingService", Service: ActivityReportingService },
    { name: "SettingsSyncService", Service: SettingsSyncService },
  ])(
    "preserves mixed initializer defects and annotations through $name.Live",
    async ({ Service }) => {
      const typed = new Error("initializer expected failure");
      const defect = new Error("initializer finalizer defect");
      const origin = Context.Service<string>("test/initializer-origin");
      spyOnMethod(Service.prototype, "initialize").mockReturnValue(
        Effect.failCause(
          Cause.annotate(
            Cause.fail(typed),
            Context.make(origin, "initializer"),
          ),
        ).pipe(Effect.ensuring(Effect.die(defect))),
      );
      const exit = await build();
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const reasons = exit.cause.reasons.filter(Cause.isDieReason);
        expect(reasons.map((reason) => reason.defect)).toEqual(
          expect.arrayContaining([typed, defect]),
        );
        const typedReason = reasons.find((reason) => reason.defect === typed)!;
        expect(
          Context.getUnsafe(Cause.reasonAnnotations(typedReason), origin),
        ).toBe("initializer");
      }
    },
  );

  it("preserves a settings shutdown failure together with its cleanup defect", async () => {
    const typed = new Error("shutdown expected failure");
    const defect = new Error("shutdown finalizer defect");
    const shutdown = SettingsSyncService.prototype.shutdown;
    spyOnMethod(SettingsSyncService.prototype, "shutdown").mockImplementation(
      function (this: SettingsSyncService) {
        return shutdown
          .call(this)
          .pipe(
            Effect.andThen(Effect.fail(typed)),
            Effect.ensuring(Effect.die(defect)),
          );
      },
    );
    expect(Exit.isSuccess(await build())).toBe(true);
    const scope = openScope!;
    openScope = null;
    const exit = await Effect.runPromiseExit(Scope.close(scope, Exit.void));
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(
        exit.cause.reasons
          .filter(Cause.isDieReason)
          .map((reason) => reason.defect),
      ).toEqual(expect.arrayContaining([typed, defect]));
    }
  });

  it.each([
    {
      name: "a failed model load is captured",
      error: new WorkerInitFailed({
        message: "Failed to initialize whisper context",
        cause: null,
      }),
      captured: true,
    },
    {
      // The worker report (LocalWorkerFailed) already carries the crash.
      name: "a worker crash is not captured twice",
      error: new WorkerCrashed({
        message: "Worker exited unexpectedly: code=1, signal=null",
      }),
      captured: false,
    },
  ])(
    "keeps the transcription service when the preload fails: $name",
    async ({ error, captured }) => {
      spyOnMethod(
        TranscriptionService.prototype,
        "isModelAvailable",
      ).mockResolvedValue(true);
      const preload = spyOnMethod(
        WhisperProvider.prototype,
        "preloadModel",
      ).mockRejectedValue(error);
      const captureException = spyOnMethod(
        TelemetryService.prototype,
        "captureException",
      );

      const exit = await build();

      expect(Exit.isSuccess(exit)).toBe(true);
      expect(preload).toHaveBeenCalled();
      expect(Context.get(builtCtx!, TranscriptionServiceTag)).toBeInstanceOf(
        TranscriptionService,
      );
      const preloadCaptures = captureException.mock.calls.filter(
        ([capturedError]) => capturedError === error,
      );
      expect(preloadCaptures).toEqual(
        captured
          ? [
              [
                error,
                {
                  source: "transcription_service",
                  stage: "preload_speech_model",
                },
              ],
            ]
          : [],
      );
    },
  );
});
