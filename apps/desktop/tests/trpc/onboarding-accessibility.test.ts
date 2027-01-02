import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shell, systemPreferences } from "electron";
import { onboardingRouter } from "../../src/trpc/routers/onboarding";

const { platform, getSystemVersion } = process;
const isTrusted = vi.mocked(systemPreferences.isTrustedAccessibilityClient);

function setup(macOSVersion: string, status = {}) {
  Object.defineProperty(process, "platform", { value: "darwin" });
  process.getSystemVersion = () => macOSVersion;
  const nativeBridge = {
    getAccessibilityStatus: vi.fn(async () => status),
    restartHelper: vi.fn(),
  };
  const permissionGuideService = { start: vi.fn(), finish: vi.fn() };
  const caller = onboardingRouter.createCaller({
    services: { nativeBridge, permissionGuideService },
  } as never);
  return { caller, nativeBridge, permissionGuideService };
}

describe("accessibility permission", () => {
  beforeEach(() => {
    isTrusted.mockReset().mockReturnValue(true);
    vi.mocked(shell.openExternal).mockReset();
  });
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    process.getSystemVersion = getSystemVersion;
  });

  it("reports access to only some apps as limited on macOS 27.3", async () => {
    const { caller, nativeBridge } = setup("27.3", {
      hasFullAccess: false,
      needsRestart: false,
    });
    expect(await caller.checkAccessibilityPermission()).toBe("limited");
    expect(nativeBridge.restartHelper).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "restarts the helper only when it needs it (%s)",
    async (needsRestart) => {
      const { caller, nativeBridge } = setup("27.3", {
        hasFullAccess: true,
        needsRestart,
      });
      expect(await caller.checkAccessibilityPermission()).toBe("granted");
      expect(nativeBridge.restartHelper).toHaveBeenCalledTimes(
        needsRestart ? 1 : 0,
      );
    },
  );

  it("keeps the plain check before macOS 27.3", async () => {
    const { caller, nativeBridge } = setup("27.2.1");
    expect(await caller.checkAccessibilityPermission()).toBe("granted");
    expect(nativeBridge.getAccessibilityStatus).not.toHaveBeenCalled();
  });

  it("ends the guide before it restarts the helper", async () => {
    const { caller, nativeBridge, permissionGuideService } = setup("27.3", {
      hasFullAccess: true,
      needsRestart: true,
    });
    await caller.checkAccessibilityPermission();
    expect(permissionGuideService.finish).toHaveBeenCalledBefore(
      nativeBridge.restartHelper,
    );
  });

  it("asks macOS and starts the guide only from macOS 27.3", async () => {
    const older = setup("27.2.1");
    await older.caller.requestAccessibilityPermission();
    expect(older.permissionGuideService.start).not.toHaveBeenCalled();
    expect(isTrusted).not.toHaveBeenCalled();
    expect(shell.openExternal).toHaveBeenLastCalledWith(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    );

    const newer = setup("28.0");
    await newer.caller.requestAccessibilityPermission();
    expect(newer.permissionGuideService.start).toHaveBeenCalled();
    expect(isTrusted).toHaveBeenCalledWith(true);
    expect(shell.openExternal).toHaveBeenLastCalledWith(
      "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility",
    );
  });
});
