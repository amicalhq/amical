// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoteEditor } from "@/renderer/main/pages/notes/components/note-editor";
import { normalizeNoteMarkdown } from "@/notes/markdown";
import type { ElectronAPI } from "@/types/electron-api";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
afterEach(cleanup);

// What a language model writes: loose list markers, a link, a table.
const MODEL_TEXT = `The team agreed on the release date. See https://example.com/plan for the plan.

## Onboarding
* The checklist has **4 steps**, down from 7.
* Test users finished it in about 2 minutes.

## Next steps
- You: send the copy to Priya by Friday.
    - Also the screenshots.
1. Confirm the review date.

| Owner | Task |
| --- | --- |
| Marco | Review |
`;

describe("the editor of a summary", () => {
  it("does not save a generated summary that the user opens and does not edit", async () => {
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    const markdown = normalizeNoteMarkdown(MODEL_TEXT);
    const viewId = "nt_aaaaaaaaaaaaaaaaaaaaaaaa";
    const api = {
      loadBody: vi.fn(() => ({
        status: "ready" as const,
        noteId: viewId,
        markdown,
        remoteVersion: 1,
      })),
      saveBody: vi.fn(() => ({ status: "saved" as const })),
      onBodyChange: vi.fn(() => () => {}),
    } satisfies ElectronAPI["notes"];
    window.electronAPI = {
      notes: { loadBody: vi.fn(), saveBody: vi.fn(), onBodyChange: vi.fn() },
    } as unknown as typeof window.electronAPI;

    const view = render(
      createElement(NoteEditor, {
        noteId: viewId,
        source: { api, id: viewId },
      }),
    );
    await waitFor(() =>
      expect(view.container.textContent).toContain("Confirm the review date"),
    );
    // Longer than the wait of the editor before a save.
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    view.unmount();

    expect(api.saveBody).not.toHaveBeenCalled();
    expect(window.electronAPI.notes.loadBody).not.toHaveBeenCalled();
    // The saved form does not change when it is made again.
    expect(normalizeNoteMarkdown(markdown)).toBe(markdown);
  });
});
