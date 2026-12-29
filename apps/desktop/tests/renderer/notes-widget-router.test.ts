// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { RouterProvider, useParams } from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ openInMain: vi.fn(), mounted: vi.fn() }));
vi.mock("@/trpc/react", () => ({
  trpcClient: { widget: { navigateMainWindow: { mutate: mocks.openInMain } } },
}));
vi.mock("@/renderer/notes-widget/NotesWidgetShell", async () => {
  const { useEffect } = await import("react");
  return {
    NotesWidgetShell: () => {
      useEffect(mocks.mounted, []);
      return `note ${useParams({ strict: false }).noteId}`;
    },
  };
});

import {
  createNotesWidgetRouter,
  noteIdOfHash,
} from "@/renderer/notes-widget/router";

const NOTE = "nt_abcdefghijklmnopqrstuvwx";
const OTHER_NOTE = "nt_bcdefghijklmnopqrstuvwxy";

afterEach(cleanup);

it("opens other pages in the main window, and its notes here", async () => {
  const router = createNotesWidgetRouter(NOTE);
  render(createElement(RouterProvider, { router: router as never }));
  await screen.findByText(`note ${NOTE}`);

  await act(() => router.navigate({ href: "/settings/ai-models?tab=speech" }));
  expect(mocks.openInMain).toHaveBeenCalledExactlyOnceWith({
    route: "/settings/ai-models?tab=speech",
  });
  await screen.findByText(`note ${NOTE}`);

  await act(() => router.navigate({ href: `/notes/${OTHER_NOTE}` }));
  await screen.findByText(`note ${OTHER_NOTE}`);
  expect(mocks.openInMain).toHaveBeenCalledOnce();
  expect(mocks.mounted).toHaveBeenCalledOnce();
  // A reload of the window opens the note that it showed.
  expect(noteIdOfHash(window.location.hash)).toBe(OTHER_NOTE);
});
