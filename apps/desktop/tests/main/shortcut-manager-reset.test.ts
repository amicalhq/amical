import { afterEach, describe, expect, it, vi } from "vitest";
import { ShortcutManager } from "../../src/main/managers/shortcut-manager";
import { getDefaultShortcuts } from "../../src/db/app-settings";
import {
  validateShortcutBindings,
  type ShortcutType,
} from "../../src/utils/shortcut-validation";

const originalPlatform = process.platform;

function setPlatform(platform: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { value: platform });
}

describe("ShortcutManager reset to defaults", () => {
  afterEach(() => {
    setPlatform(originalPlatform);
  });

  // The reset skips per-binding validation, so the defaults must be valid as
  // a set on each platform.
  it.each(["darwin", "win32", "linux"] as const)(
    "uses defaults that pass validation on %s",
    (platform) => {
      setPlatform(platform);
      const defaults = getDefaultShortcuts();

      for (const type of Object.keys(defaults) as ShortcutType[]) {
        expect(
          validateShortcutBindings({
            candidateBindings: defaults[type],
            candidateType: type,
            shortcutsByType: defaults,
            platform,
          }).valid,
        ).toBe(true);
      }
    },
  );

  it("stores the defaults and syncs them to the native helper", async () => {
    const defaults = {
      pushToTalk: [[63]],
      toggleRecording: [[63, 49]],
      pasteLastTranscript: [[55, 59, 9]],
      newNote: [[55, 59, 45]],
      draftMode: [[63, 59]],
    };
    const resetShortcuts = vi.fn().mockResolvedValue(defaults);
    const syncNativeShortcuts = vi.fn().mockResolvedValue(true);
    const manager = ShortcutManager.createForTests(
      { resetShortcuts } as never,
      { setShortcuts: syncNativeShortcuts } as never,
    );

    await manager.resetShortcutsToDefaults();

    expect(resetShortcuts).toHaveBeenCalledTimes(1);
    expect(syncNativeShortcuts).toHaveBeenCalledWith({
      subsetChords: [[63], [63, 59]],
      exactChords: [
        [63, 49],
        [55, 59, 9],
        [55, 59, 45],
      ],
    });
  });
});
