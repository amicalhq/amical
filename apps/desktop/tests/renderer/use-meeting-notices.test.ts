// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { MeetingNotice } from "@/types/meeting-notice";

const mocks = vi.hoisted(() => ({
  toast: { custom: vi.fn(), dismiss: vi.fn() },
  close: vi.fn(),
  notices: (_notices: unknown) => {},
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" } }),
}));
vi.mock("@/renderer/widget/components/WidgetToast", () => ({
  WidgetToast: () => null,
}));
vi.mock("@/trpc/react", () => ({
  api: {
    meetingNotes: {
      onNotices: {
        useSubscription: (
          _input: undefined,
          { onData }: { onData: (notices: unknown) => void },
        ) => {
          mocks.notices = onData;
        },
      },
      closeNotice: { useMutation: () => ({ mutate: mocks.close }) },
    },
    widget: {
      openNotesWindow: { useMutation: () => ({ mutate: vi.fn() }) },
      navigateMainWindow: { useMutation: () => ({ mutate: vi.fn() }) },
    },
  },
}));

import { useMeetingNotices } from "@/renderer/widget/hooks/useMeetingNotices";

const failed = { reason: "speech_model_not_selected" } as const;
const idle: Parameters<typeof useMeetingNotices>[0] = {
  startFailure: null,
  onStartFailureClosed: vi.fn(),
  recordingId: undefined,
  hidden: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  let id = 0;
  mocks.toast.custom.mockImplementation(() => ++id);
});

it("shows the reason of each start that fails, until a recording runs", () => {
  const { rerender } = renderHook(useMeetingNotices, { initialProps: idle });
  rerender({ ...idle, startFailure: failed });
  // The next click: no failure is known until it ends.
  rerender(idle);
  expect(mocks.toast.dismiss).toHaveBeenLastCalledWith(1);
  rerender({ ...idle, startFailure: failed });
  expect(mocks.toast.custom).toHaveBeenCalledTimes(2);

  rerender({ ...idle, startFailure: failed, recordingId: "rec_a" });
  expect(idle.onStartFailureClosed).toHaveBeenCalledOnce();
});

it("keeps a notice while the review of a draft has its place", () => {
  const { result, rerender } = renderHook(useMeetingNotices, {
    initialProps: idle,
  });
  const notice: MeetingNotice = {
    id: "rec_a:silent_microphone",
    noteId: "nt_a",
    kind: "silent_microphone",
  };
  act(() => mocks.notices([notice]));
  expect(result.current.hasVisibleNotice).toBe(true);
  rerender({ ...idle, hidden: true });
  expect(result.current.hasVisibleNotice).toBe(false);
  expect(mocks.toast.dismiss).toHaveBeenLastCalledWith(1);
  rerender(idle);
  expect(mocks.toast.custom).toHaveBeenCalledTimes(2);
  expect(mocks.close).not.toHaveBeenCalled();
});

it("tells for a moment how many minutes a recording has left", () => {
  renderHook(useMeetingNotices, { initialProps: idle });
  act(() =>
    mocks.notices([
      {
        id: "rec_a:time_left",
        noteId: "nt_a",
        kind: "time_left",
        leftMs: 7.2 * 60_000,
      },
    ]),
  );
  const [render, { duration }] = mocks.toast.custom.mock.calls[0]!;
  expect(duration).toBe(8000);
  const { title, primaryAction } = render().props.children.props;
  expect(title.params).toEqual({ time: "8 min" });
  expect(primaryAction).toBeUndefined();
});
