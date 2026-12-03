// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  dismiss: vi.fn(),
  navigate: vi.fn(),
  openWebSession: vi.fn(),
  toastRenders: new Map<number, (id: number) => unknown>(),
  subscription: undefined as
    | {
        onData: (notification: unknown) => void;
        onError: (error: unknown) => void;
      }
    | undefined,
  toastId: 0,
  toastOptions: new Map<
    number,
    { onDismiss: () => void; onAutoClose: () => void }
  >(),
  track: vi.fn(),
  play: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/trpc/react", () => ({
  api: {
    recording: {
      widgetNotifications: {
        useSubscription: (
          _input: undefined,
          subscription: {
            onData: (notification: unknown) => void;
            onError: (error: unknown) => void;
          },
        ) => {
          mocks.subscription = subscription;
        },
      },
    },
    telemetry: {
      trackEvent: { useMutation: () => ({ mutate: mocks.track }) },
    },
    widget: {
      navigateMainWindow: {
        useMutation: () => ({ mutate: mocks.navigate }),
      },
    },
    vocabulary: {
      undoLearned: {
        useMutation: () => ({ mutate: vi.fn() }),
      },
    },
    auth: {
      openWebSession: {
        useMutation: () => ({ mutate: mocks.openWebSession }),
      },
    },
  },
}));

vi.mock("sonner", () => ({
  toast: {
    custom: vi.fn(
      (
        render: (id: number) => unknown,
        options: { onDismiss: () => void; onAutoClose: () => void },
      ) => {
        const id = ++mocks.toastId;
        mocks.toastOptions.set(id, options);
        mocks.toastRenders.set(id, render);
        return id;
      },
    ),
    dismiss: mocks.dismiss,
  },
}));

import { useWidgetNotifications } from "@/renderer/widget/hooks/useWidgetNotifications";

vi.stubGlobal(
  "Audio",
  class {
    play = mocks.play;
  },
);

const notification = {
  id: "notification-id",
  type: "no_audio" as const,
  title: "No audio",
  description: "Check your microphone",
  timestamp: 1,
};

beforeEach(() => {
  mocks.dismiss.mockClear();
  mocks.navigate.mockClear();
  mocks.openWebSession.mockClear();
  mocks.toastRenders.clear();
  mocks.subscription = undefined;
  mocks.toastId = 0;
  mocks.toastOptions.clear();
  mocks.track.mockClear();
  mocks.play.mockClear();
});

describe("useWidgetNotifications", () => {
  it("keeps the visibility hold until the last toast closes", () => {
    const { result, unmount } = renderHook(() =>
      useWidgetNotifications("idle"),
    );

    act(() => {
      mocks.subscription?.onData(notification);
      mocks.subscription?.onData({ ...notification, id: "second" });
    });

    expect(result.current).toEqual({
      hasVisibleNotification: true,
      notificationSequence: 2,
    });

    act(() => mocks.toastOptions.get(1)?.onDismiss());

    expect(result.current.hasVisibleNotification).toBe(true);

    act(() => mocks.toastOptions.get(2)?.onAutoClose());

    expect(result.current).toEqual({
      hasVisibleNotification: false,
      notificationSequence: 2,
    });

    unmount();
  });

  it("clears stale toasts when a new recording starts", () => {
    const { rerender, result, unmount } = renderHook(
      ({ state }: { state: "idle" | "recording" }) =>
        useWidgetNotifications(state),
      { initialProps: { state: "idle" } },
    );

    act(() => mocks.subscription?.onData(notification));
    rerender({ state: "recording" });

    expect(mocks.dismiss).toHaveBeenCalledWith(1);
    expect(result.current).toEqual({
      hasVisibleNotification: false,
      notificationSequence: 1,
    });

    unmount();
  });

  it("opens a signed-in web session for an openWebSession action", () => {
    const { unmount } = renderHook(() => useWidgetNotifications("idle"));
    const upgrade = {
      label: "Upgrade",
      command: {
        kind: "openWebSession" as const,
        returnPath: "/organization/billing?from=quota",
      },
    };

    act(() =>
      mocks.subscription?.onData({ ...notification, primaryAction: upgrade }),
    );
    const toastElement = mocks.toastRenders.get(1)?.(1) as {
      props: { onActionClick: (action: typeof upgrade) => void };
    };
    act(() => toastElement.props.onActionClick(upgrade));

    expect(mocks.openWebSession).toHaveBeenCalledWith({
      returnPath: "/organization/billing?from=quota",
    });
    expect(mocks.navigate).not.toHaveBeenCalled();

    unmount();
  });

  it("plays the error chime only for error toasts", () => {
    const { unmount } = renderHook(() => useWidgetNotifications("idle"));

    act(() => {
      mocks.subscription?.onData(notification);
      mocks.subscription?.onData({
        ...notification,
        type: "vocabulary_learned",
        tone: "success",
      });
      mocks.subscription?.onData({
        ...notification,
        type: "recording_duration_warning",
      });
      mocks.subscription?.onData({
        ...notification,
        type: "recording_auto_stopped",
      });
    });
    expect(mocks.play).toHaveBeenCalledTimes(1);

    unmount();
  });
});
