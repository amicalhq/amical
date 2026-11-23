// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  dismiss: vi.fn(),
  navigate: vi.fn(),
  openWebSession: vi.fn(),
  copyText: vi.fn(),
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
  setPassThroughReason: vi.fn(),
}));

vi.mock("@/renderer/widget/pass-through", () => ({
  setPassThroughReason: mocks.setPassThroughReason,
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
      copyText: {
        useMutation: () => ({ mutate: mocks.copyText }),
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
  mocks.copyText.mockClear();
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

  it("keeps the whole window visible on Linux while a toast shows", () => {
    vi.stubGlobal("electronAPI", { platform: "linux" });
    const { unmount } = renderHook(() => useWidgetNotifications("idle"));

    act(() => mocks.subscription?.onData(notification));
    expect(mocks.setPassThroughReason).toHaveBeenLastCalledWith(
      "toast-visible",
      true,
    );

    act(() => mocks.toastOptions.get(1)?.onAutoClose());
    expect(mocks.setPassThroughReason).toHaveBeenLastCalledWith(
      "toast-visible",
      false,
    );

    unmount();
    vi.stubGlobal("electronAPI", undefined);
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

  it.each([
    {
      command: {
        kind: "openWebSession" as const,
        returnPath: "/organization/billing?from=quota",
      },
      mutate: () => mocks.openWebSession,
      sent: { returnPath: "/organization/billing?from=quota" },
    },
    {
      command: { kind: "copyText" as const, text: "hello world" },
      mutate: () => mocks.copyText,
      sent: "hello world",
    },
  ])("runs the $command.kind command", ({ command, mutate, sent }) => {
    const { unmount } = renderHook(() => useWidgetNotifications("idle"));
    const action = { label: "Action", command };

    act(() =>
      mocks.subscription?.onData({ ...notification, primaryAction: action }),
    );
    const toastElement = mocks.toastRenders.get(1)?.(1) as {
      props: { onActionClick: (action: unknown) => void };
    };
    act(() => toastElement.props.onActionClick(action));

    expect(mutate()).toHaveBeenCalledWith(sent);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.dismiss).toHaveBeenCalledWith(1);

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
