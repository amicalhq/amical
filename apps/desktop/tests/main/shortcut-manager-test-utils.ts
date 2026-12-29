import { vi } from "vite-plus/test";
import { ShortcutManager } from "../../src/main/managers/shortcut-manager";

export type ShortcutManagerInternals = {
  shortcuts: {
    pushToTalk: number[][];
    toggleRecording: number[][];
    pasteLastTranscript: number[][];
    newNote: number[][];
    draftMode: number[][];
  };
  addActiveKey(keyCode: number): void;
  removeActiveKey(keyCode: number): void;
  getActiveKeys(): number[];
};

type RecheckArgs = { pressedKeyCodes: number[] };
type RecheckResult = { staleKeyCodes: number[] };

// Configure a PTT-only shortcut. The default matches the abstract `A = 101`
// keycode the shortcut-manager test files share.
export const usePttShortcut = (
  internals: ShortcutManagerInternals,
  keys: number[] = [101],
) => {
  internals.shortcuts = {
    pushToTalk: [keys],
    toggleRecording: [],
    pasteLastTranscript: [],
    newNote: [],
    draftMode: [],
  };
};

// Configure a toggle-only shortcut. The default matches the abstract
// `A = 101`, `B = 102` keycodes the shortcut-manager test files share.
export const useToggleShortcut = (
  internals: ShortcutManagerInternals,
  keys: number[] = [101, 102],
) => {
  internals.shortcuts = {
    pushToTalk: [],
    toggleRecording: [keys],
    pasteLastTranscript: [],
    newNote: [],
    draftMode: [],
  };
};

// setTimeout(0) is a macrotask: it runs after the resync RPC promise and its
// follow-on prune microtasks have settled.
export const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Build a ShortcutManager wired to a mock native bridge.
 *
 * The native helper's resync reports back every requested key that the OS says
 * is not actually physically down. `physicallyDown` is mutable so a test can
 * drop a key (simulating a missed key-up) between resync calls; omitting it
 * means every held key is genuinely down (nothing is ever stale). Pass
 * `recheck` to fully control the RPC, e.g. to hold a response in flight.
 *
 * Shortcuts start empty — assign `internals.shortcuts` per test. The timeline
 * mirrors how recording-manager consumes the events: PTT is edge-detected (act
 * only on changes), toggle fires directly, so it is the exact event sequence
 * that would drive the recording FSM.
 */
export const createManager = (
  opts: {
    physicallyDown?: Set<number>;
    recheck?: (args: RecheckArgs) => Promise<RecheckResult>;
  } = {},
) => {
  const { physicallyDown } = opts;
  const recheckPressedKeys = vi.fn(
    opts.recheck ??
      (async ({ pressedKeyCodes }: RecheckArgs): Promise<RecheckResult> => ({
        staleKeyCodes: physicallyDown
          ? pressedKeyCodes.filter((code) => !physicallyDown.has(code))
          : [],
      })),
  );
  const nativeBridge = { recheckPressedKeys } as unknown;

  const manager = ShortcutManager.createForTests(
    {} as never,
    nativeBridge as never,
  );
  const internals = manager as unknown as ShortcutManagerInternals;
  internals.shortcuts = {
    pushToTalk: [],
    toggleRecording: [],
    pasteLastTranscript: [],
    newNote: [],
    draftMode: [],
  };

  const timeline: string[] = [];
  let lastPtt = false;
  manager.on("ptt-state-changed", (pressed: boolean) => {
    if (pressed !== lastPtt) {
      lastPtt = pressed;
      timeline.push(pressed ? "press" : "release");
    }
  });
  manager.on("toggle-recording-triggered", () => timeline.push("toggle"));

  return { manager, internals, timeline, recheckPressedKeys };
};
