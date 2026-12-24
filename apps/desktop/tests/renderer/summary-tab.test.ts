// @vitest-environment jsdom

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SummaryTab } from "../../src/renderer/main/pages/notes/components/summary-tab";
import type { NoteSummaryState } from "../../src/services/meeting-notes/generation-service";

vi.mock("@/trpc/react", () => {
  const mutation = {
    useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  };
  return {
    api: {
      meetingNotes: {
        requestGeneration: mutation,
        cancel: mutation,
        retry: mutation,
      },
      noteRecording: { stop: mutation },
    },
  };
});
vi.mock("@tanstack/react-router", () => ({ Link: () => null }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "de" }, t: (key: string) => key }),
}));
vi.mock("../../src/renderer/main/pages/notes/components/note-editor", () => ({
  NoteEditor: () => null,
}));

const SUMMARY = "settings.notes.meeting.summary";

describe("a cloud summary that is not there", () => {
  afterEach(cleanup);

  const show = (state: Partial<NoteSummaryState>) =>
    render(
      React.createElement(SummaryTab, {
        noteId: "nt_a",
        recordings: [],
        summary: {
          view: null,
          generation: null,
          failed: null,
          empty: false,
          producer: { ok: true, producer: "cloud" },
          ...state,
        },
      }),
    );
  const failed = (locale: string) => ({
    id: "run_a",
    // Also a code that this version does not know shows its text.
    code: "NEW_CODE",
    text: { locale, message: "Text of the server" },
  });

  it("shows the text of the server only in the language of the app", () => {
    show({ failed: failed("de") });
    expect(screen.getByRole("alert").textContent).toContain(
      "Text of the server",
    );
    expect(screen.getByRole("button")).toBeTruthy();
    cleanup();
    show({ failed: failed("en") });
    expect(screen.getByRole("alert").textContent).toContain(
      `${SUMMARY}.failed.default`,
    );
  });

  it("recordings without text are no error, and there is nothing to try again", () => {
    show({ empty: true });
    expect(screen.getByText(`${SUMMARY}.noSpeech.title`)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
