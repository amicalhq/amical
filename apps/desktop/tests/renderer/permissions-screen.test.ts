// @vitest-environment jsdom

import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PermissionsScreen } from "../../src/renderer/onboarding/components/screens/PermissionsScreen";

type MicStatus = "granted" | "denied" | "not-determined";

const mocks = vi.hoisted(() => ({
  requestMicPermission: vi.fn(),
  openExternal: vi.fn(),
  requestAccessibilityPermission: vi.fn(),
  trackEvent: vi.fn(),
  hasOverrideList: false,
  getUserMedia: vi.fn(),
  stopTrack: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));

vi.mock("@/trpc/react", () => ({
  api: {
    onboarding: {
      requestMicrophonePermission: {
        useMutation: () => ({ mutateAsync: mocks.requestMicPermission }),
      },
      openExternal: {
        useMutation: () => ({ mutateAsync: mocks.openExternal }),
      },
      requestAccessibilityPermission: {
        useMutation: () => ({ mutate: mocks.requestAccessibilityPermission }),
      },
      hasProtectionOverrideList: {
        useQuery: () => ({ data: mocks.hasOverrideList }),
      },
    },
    telemetry: {
      trackEvent: { useMutation: () => ({ mutate: mocks.trackEvent }) },
    },
  },
}));

/** Holds the mic status like the onboarding App does; each check reports
 * `statusAfterCheck`, as Windows would after the mic open. */
function Harness({ statusAfterCheck }: { statusAfterCheck: MicStatus }) {
  const [microphone, setMicrophone] = useState<MicStatus>("denied");
  return React.createElement(PermissionsScreen, {
    onNext: vi.fn(),
    onBack: vi.fn(),
    permissions: { microphone, accessibility: "granted" },
    platform: "win32",
    checkPermissions: async () => setMicrophone(statusAfterCheck),
  });
}

describe("PermissionsScreen on Windows", () => {
  beforeEach(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: mocks.getUserMedia },
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("opens and closes the mic, then shows the granted state", async () => {
    mocks.getUserMedia.mockResolvedValue({
      getTracks: () => [{ stop: mocks.stopTrack }],
    });
    render(React.createElement(Harness, { statusAfterCheck: "granted" }));

    fireEvent.click(screen.getByText("onboarding.permissions.actions.request"));

    await screen.findByText("onboarding.permissions.status.granted");
    expect(mocks.getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(mocks.stopTrack).toHaveBeenCalled();
    expect(mocks.requestMicPermission).not.toHaveBeenCalled();
    expect(
      screen.queryByText("onboarding.permissions.microphone.windowsBlocked"),
    ).toBeNull();
  });

  it("shows the blocked hint and opens Windows settings when access stays off", async () => {
    mocks.getUserMedia.mockRejectedValue(
      new DOMException("Permission denied", "NotAllowedError"),
    );
    render(React.createElement(Harness, { statusAfterCheck: "denied" }));

    fireEvent.click(screen.getByText("onboarding.permissions.actions.request"));

    await screen.findByText("onboarding.permissions.microphone.windowsBlocked");
    fireEvent.click(
      screen.getByText("onboarding.permissions.actions.openSettings"),
    );
    expect(mocks.openExternal).toHaveBeenCalledWith({
      url: "ms-settings:privacy-microphone",
    });
  });
});

describe("PermissionsScreen accessibility row on macOS", () => {
  const prefix = "onboarding.permissions.accessibility";

  const renderRow = (
    accessibility: "granted" | "limited" | "denied",
    hasOverrideList: boolean,
  ) => {
    mocks.hasOverrideList = hasOverrideList;
    render(
      React.createElement(PermissionsScreen, {
        onNext: vi.fn(),
        onBack: vi.fn(),
        permissions: { microphone: "granted", accessibility },
        platform: "darwin",
        checkPermissions: vi.fn(),
      }),
    );
  };

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("does not accept access to only some apps and shows how to add the app again", () => {
    renderRow("limited", true);

    screen.getByText(`${prefix}.override.title`);
    screen.getByText(`${prefix}.override.limited`);
    screen.getByText(`${prefix}.override.choose`);
    const next = screen.getByRole("button", { name: /next|continue/i });
    expect(next).toHaveProperty("disabled", true);
    expect(mocks.trackEvent).toHaveBeenCalledWith({
      event: "onboarding_permission_status",
      payload: { microphone: "granted", accessibility: "limited" },
    });

    fireEvent.click(
      screen.getByText("onboarding.permissions.actions.openSettings"),
    );
    expect(mocks.requestAccessibilityPermission).toHaveBeenCalled();
  });

  it("shows no steps on a macOS with the older list", () => {
    renderRow("denied", false);

    screen.getByText(`${prefix}.title`);
    screen.getByText(`${prefix}.description`);
    expect(screen.queryByText(`${prefix}.override.add`)).toBeNull();
  });
});
