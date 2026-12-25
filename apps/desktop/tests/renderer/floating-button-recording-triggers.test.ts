// @vitest-environment jsdom

import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RecordingStatus } from "@/hooks/useRecording";

vi.mock("@/components/RippleWaveform", () => ({
  RippleWaveform: () => null,
}));

vi.mock("@/hooks/use-note-window-enabled", () => ({
  useNoteWindowEnabled: () => false,
}));

vi.mock("@/trpc/react", () => ({
  api: {
    noteRecording: {
      pause: { useMutation: () => ({}) },
      resume: { useMutation: () => ({}) },
      stop: { useMutation: () => ({}) },
      noteTitle: { useQuery: () => ({}) },
    },
    widget: {
      openNotesWindow: {
        useMutation: () => ({ mutateAsync: vi.fn() }),
      },
      showContextMenu: {
        useMutation: () => ({ mutateAsync: vi.fn() }),
      },
    },
    settings: {
      getShortcuts: {
        useQuery: () => ({ data: undefined, refetch: vi.fn() }),
      },
    },
  },
}));

vi.mock("@/renderer/widget/pass-through", () => ({
  setPassThroughReason: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { FloatingButton } from "@/renderer/widget/pages/widget/components/FloatingButton";

describe("FloatingButton recording triggers", () => {
  it.each([
    {
      state: "recording",
      button: "widget.controls.cancel",
      expected: "dismiss",
    },
    {
      state: "starting",
      button: "widget.controls.cancel",
      expected: "dismiss",
    },
    {
      state: "recording",
      button: "widget.controls.finish",
      expected: "stop",
    },
    {
      state: "starting",
      button: "widget.controls.finish",
      expected: "stop",
    },
  ] as const)(
    "I-51 routes $button while $state",
    ({ state, button, expected }) => {
      const startRecording = vi.fn().mockResolvedValue(undefined);
      const stopRecording = vi.fn().mockResolvedValue(undefined);
      const dismissRecording = vi.fn().mockResolvedValue(undefined);
      const recordingStatus: RecordingStatus = {
        sessionId: "session-1",
        state,
        mode: "hands-free",
        isDraft: false,
        stopKind: "none",
        stopOrigin: "none",
      };

      render(
        React.createElement(FloatingButton, {
          recordingStatus,
          audioLevelRef: { current: 0 },
          startRecording,
          stopRecording,
          dismissRecording,
          hintAllowed: true,
          note: null,
          recordNote: null,
          reviewOpen: false,
        }),
      );

      fireEvent.click(screen.getByRole("button", { name: button }));

      expect(stopRecording).toHaveBeenCalledTimes(expected === "stop" ? 1 : 0);
      expect(dismissRecording).toHaveBeenCalledTimes(
        expected === "dismiss" ? 1 : 0,
      );
      expect(startRecording).not.toHaveBeenCalled();
    },
  );
});
