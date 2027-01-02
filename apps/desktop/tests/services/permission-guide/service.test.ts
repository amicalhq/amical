import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { screen } from "electron";
import { PermissionGuideService } from "../../../src/services/permission-guide/service";

const list = { layer: 0, x: 1500, y: 100, width: 740, height: 681 };
const buttons = { override: "", allow: "", ok: "", add: "", done: "" };
const open = {
  isRunning: true,
  isFrontmost: true,
  isRightToLeft: false,
  hasPermission: false,
  hasFullAccess: false,
  windows: [list],
  buttons,
};

function setup() {
  let state = { ...open, isRunning: false, isFrontmost: false, windows: [] };
  const window = {
    getBounds: () => ({}),
    setBounds: vi.fn(),
    isDestroyed: () => false,
    close: vi.fn(),
  };
  const windowManager = {
    createPermissionGuideWindow: vi.fn(() => window),
    focusOnboardingWindow: vi.fn(),
  };
  const getSystemSettingsState = vi.fn(async () => state);
  const service = new PermissionGuideService(
    { getSystemSettingsState } as never,
    windowManager as never,
  );
  service.start();
  return {
    service,
    window,
    windowManager,
    getSystemSettingsState,
    show: async (next: Partial<typeof open>) => {
      state = { ...open, ...next } as typeof state;
      await vi.advanceTimersByTimeAsync(200);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(screen.getDisplayMatching).mockReturnValue({
    workArea: { x: 1400, y: 25, width: 1512, height: 920 },
  } as never);
});
afterEach(() => void vi.useRealTimers());

it("shows the step beside System Settings, only while it is in front", async () => {
  const { service, window, show } = setup();
  const views: unknown[] = [];
  service.onChange(() => views.push(service.getView()?.step ?? null));

  await vi.advanceTimersByTimeAsync(500);
  expect(service.getView()).toBeNull();

  await show({});
  expect(window.setBounds).toHaveBeenLastCalledWith({
    x: 1400,
    y: 25,
    width: 1512,
    height: 920,
  });
  expect(service.getView()).toMatchObject({
    step: "add",
    target: { x: 100, y: 75, width: 740, height: 681 },
    displayWidth: 1512,
  });

  await show({ isFrontmost: false });
  await show({});
  // One event per change, not one per read
  expect(views).toEqual(["add", null, "add"]);
  await service.stop();
});

it("ends with full access and shows the setup window", async () => {
  const { service, window, windowManager, getSystemSettingsState, show } =
    setup();
  await show({});
  await show({ hasPermission: true, hasFullAccess: true });

  expect(service.getView()).toBeNull();
  expect(window.close).toHaveBeenCalledOnce();
  expect(windowManager.focusOnboardingWindow).toHaveBeenCalledOnce();
  const reads = getSystemSettingsState.mock.calls.length;
  await vi.advanceTimersByTimeAsync(500);
  expect(getSystemSettingsState).toHaveBeenCalledTimes(reads);
});

it("ends when the user closes System Settings, and can start again", async () => {
  const { service, window, windowManager, show } = setup();
  await show({});
  service.start();
  expect(windowManager.createPermissionGuideWindow).toHaveBeenCalledOnce();

  await show({ isRunning: false, isFrontmost: false, windows: [] });
  expect(window.close).toHaveBeenCalledOnce();
  expect(windowManager.focusOnboardingWindow).not.toHaveBeenCalled();

  service.start();
  expect(windowManager.createPermissionGuideWindow).toHaveBeenCalledTimes(2);
  await service.stop();
});
