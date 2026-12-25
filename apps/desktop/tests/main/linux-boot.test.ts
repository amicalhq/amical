import { EventEmitter } from "node:events";
import { systemPreferences } from "electron";
import { Effect, Exit, Layer, Scope } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

// Linux, as the boot path sees it.
vi.mock("../../src/utils/platform", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    isLinux: () => true,
    isMacOS: () => false,
    isWindows: () => false,
  };
});

import { ShortcutManager } from "../../src/main/managers/shortcut-manager";
import { OnboardingService } from "../../src/services/onboarding-service";
import {
  AppScopeTag,
  NativeBridgeTag,
  RecordingLifecycleTag,
  SettingsServiceTag,
} from "../../src/main/runtime/tags";
import type { SettingsService } from "../../src/services/settings-service";
import type { TelemetryService } from "../../src/services/telemetry-service";
import type { ModelService } from "../../src/services/model-service";

const SHORTCUTS = {
  pushToTalk: [[63]],
  toggleRecording: [],
  pasteLastTranscript: [],
  newNote: [],
  draftMode: [],
};

describe("Linux boot", () => {
  let scope: Scope.Closeable | null = null;

  afterEach(async () => {
    if (scope) {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      scope = null;
    }
    vi.restoreAllMocks();
  });

  it("reads the capabilities again when the helper says that they changed", async () => {
    const bridge = Object.assign(new EventEmitter(), {
      refreshHelperCapabilities: vi.fn(async () => null),
      getHelperCapabilities: vi.fn(() => null),
      setShortcuts: vi.fn(async () => ({ success: true })),
      setAllowInjectedKeys: vi.fn(async () => ({ success: true })),
      recheckPressedKeys: vi.fn(async () => ({ staleKeyCodes: [] })),
    });
    scope = Effect.runSync(Scope.make());
    await Effect.runPromise(
      Layer.build(
        ShortcutManager.Live.pipe(
          Layer.provide(
            Layer.succeed(SettingsServiceTag, {
              getShortcuts: async () => SHORTCUTS,
              getPreferences: async () => ({ allowInjectedKeys: false }),
            } as never),
          ),
          Layer.provide(Layer.succeed(NativeBridgeTag, bridge as never)),
          Layer.provide(
            Layer.succeed(RecordingLifecycleTag, {
              bindShortcutManager: vi.fn(),
            } as never),
          ),
          Layer.provide(Layer.succeed(AppScopeTag, scope)),
        ),
      ).pipe(Scope.provide(scope)),
    );
    await vi.waitFor(() =>
      expect(bridge.setShortcuts).toHaveBeenCalledTimes(1),
    );

    // For example, the desktop portal answered after the first probe.
    bridge.emit("helperEvent", { type: "capabilitiesChanged" });
    await vi.waitFor(() =>
      expect(bridge.setShortcuts).toHaveBeenCalledTimes(2),
    );
    expect(bridge.refreshHelperCapabilities).toHaveBeenCalledTimes(2);
  });

  it.each([
    [null, false],
    ["none", false],
    ["per-key", true],
  ] as const)(
    "reports shortcuts from the helper's key input mode (%s)",
    (keyInputMode, available) => {
      const bridge = {
        getHelperCapabilities: () => (keyInputMode ? { keyInputMode } : null),
      };
      const manager = ShortcutManager.createForTests(
        {} as never,
        bridge as never,
      );
      expect(manager.shortcutsAvailable()).toBe(available);
    },
  );

  it("passes the microphone check although Electron has no permission API", () => {
    // Electron defines getMediaAccessStatus only on macOS and Windows.
    const prefs = systemPreferences as unknown as Record<string, unknown>;
    const original = prefs.getMediaAccessStatus;
    delete prefs.getMediaAccessStatus;
    try {
      const service = OnboardingService.createForTests(
        {} as SettingsService,
        {} as TelemetryService,
        {} as ModelService,
      );
      expect(service.checkSystemPermissions().microphone).toBe(true);
    } finally {
      prefs.getMediaAccessStatus = original;
    }
  });
});
