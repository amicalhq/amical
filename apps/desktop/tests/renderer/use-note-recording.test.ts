// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  type UseQueryOptions,
} from "@tanstack/react-query";
import { expect, it, vi } from "vite-plus/test";

const shown = { recordingId: "rec_a", noteId: "nt_a", capturing: true };
const readView = vi.hoisted(() => vi.fn());
vi.mock("@/trpc/react", async () => {
  const { useEffect } = await import("react");
  return {
    api: {
      useUtils: () => ({ noteRecording: { view: { invalidate: () => {} } } }),
      noteRecording: {
        view: {
          useQuery: (_input: undefined, options: Partial<UseQueryOptions>) =>
            useQuery({ queryKey: ["view"], queryFn: readView, ...options }),
        },
        onChange: {
          useSubscription: (
            _input: undefined,
            { onData }: { onData: (recording: typeof shown) => void },
          ) => useEffect(() => onData(shown), []),
        },
      },
    },
  };
});

import { useNoteRecording } from "@/hooks/use-note-recording";

it("gives a note only its own recording, also after that note was open", async () => {
  readView.mockResolvedValue({
    ...shown,
    phase: "recording",
    elapsedMs: 1000,
    timeLeftMs: null,
    tracks: [],
    segments: [],
    partials: [],
  });
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const open = (noteId?: string) =>
    renderHook(() => useNoteRecording(noteId), { wrapper });

  const recorded = open("nt_a");
  await waitFor(() => expect(recorded.result.current?.noteId).toBe("nt_a"));
  recorded.unmount();
  const other = open("nt_b");
  // The widget shows the recording of each note.
  const widget = open();
  await waitFor(() => expect(widget.result.current?.noteId).toBe("nt_a"));
  expect(other.result.current).toBeNull();
});
