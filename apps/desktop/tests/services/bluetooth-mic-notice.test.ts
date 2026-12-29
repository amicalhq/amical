import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  bluetoothMicNotices,
  watchBluetoothMic,
} from "../../src/services/bluetooth-mic-notice";
import { isBluetoothMicLabel } from "../../src/utils/audio-devices";

const BLUETOOTH = "WH-1000XM6 (Bluetooth)";
const BUILT_IN = "MacBook Pro Microphone (Built-in)";

function fakeLifecycle() {
  type Snapshot = { sessionId?: string; metadata?: { microphone?: string } };
  const snapshotListeners = new Set<(s: Snapshot) => void>();
  const notificationListeners = new Set<() => void>();
  const pasteListeners = new Set<(session: string) => void>();
  const subscribe =
    <T>(listeners: Set<T>) =>
    (listener: T) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
  let sessionCount = 0;
  return {
    lifecycle: {
      onSnapshot: subscribe(snapshotListeners),
      onNotification: subscribe(notificationListeners),
      onSessionPasteConfirmed: subscribe(pasteListeners),
    },
    // One dictation with `microphone`; the paste lands after the session.
    dictate(microphone: string, { toast = false } = {}) {
      const sessionId = `s${++sessionCount}`;
      snapshotListeners.forEach((listener) => listener({ sessionId }));
      snapshotListeners.forEach((listener) =>
        listener({ sessionId, metadata: { microphone } }),
      );
      if (toast) notificationListeners.forEach((listener) => listener());
      snapshotListeners.forEach((listener) => listener({}));
      pasteListeners.forEach((listener) => listener(sessionId));
    },
  };
}

describe("watchBluetoothMic", () => {
  let shown: unknown[];
  let stopListening: () => void;

  beforeEach(() => {
    shown = [];
    stopListening = bluetoothMicNotices.onNotice((n) => shown.push(n));
  });

  afterEach(() => {
    stopListening();
  });

  function start(count = 0, { onboarding = false } = {}) {
    const { lifecycle, dictate } = fakeLifecycle();
    const state = { count };
    const settingsService = {
      getBluetoothMicNoticeCount: vi.fn(async () => state.count),
      setBluetoothMicNoticeCount: vi.fn(async (next: number) => {
        state.count = next;
      }),
    };
    const stop = watchBluetoothMic({
      lifecycle: lifecycle as never,
      settingsService: settingsService as never,
      isOnboardingOpen: () => onboarding,
    });
    return { dictate, state, stop };
  }

  it("shows the tip once per launch after a pasted Bluetooth dictation", async () => {
    const { dictate, state, stop } = start();

    dictate(BLUETOOTH);
    dictate(BLUETOOTH);
    await vi.waitFor(() => expect(shown).toHaveLength(1));

    expect(shown[0]).toMatchObject({ type: "bluetooth_mic", tone: "info" });
    expect(state.count).toBe(1);
    stop();
  });

  it("skips a dictation that showed a toast or used another mic", async () => {
    const { dictate, stop } = start();

    dictate(BLUETOOTH, { toast: true });
    dictate(BUILT_IN);
    await Promise.resolve();

    expect(shown).toHaveLength(0);
    stop();
  });

  it("skips onboarding test dictations without counting them", async () => {
    const { dictate, state, stop } = start(0, { onboarding: true });

    dictate(BLUETOOTH);
    await Promise.resolve();

    expect(shown).toHaveLength(0);
    expect(state.count).toBe(0);
    stop();
  });

  it("stops after three shows on this device", async () => {
    const { dictate, state, stop } = start(3);

    dictate(BLUETOOTH);
    await Promise.resolve();

    expect(shown).toHaveLength(0);
    expect(state.count).toBe(3);
    stop();
  });
});

describe("isBluetoothMicLabel", () => {
  it.each([
    [BLUETOOTH, true],
    ["Headset (WH-1000XM4 Hands-Free AG Audio)", true],
    ["Headset Microphone (AirPods Pro)", true],
    [BUILT_IN, false],
    ["Microphone (Realtek(R) Audio)", false],
  ])("%s → %s", (label, expected) => {
    expect(isBluetoothMicLabel(label)).toBe(expected);
  });
});
