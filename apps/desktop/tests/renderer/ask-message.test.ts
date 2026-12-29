// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { AskMessage } from "../../src/renderer/main/components/ask/ask-message";
import en from "../../src/i18n/locales/en.json";
import type {
  AskError,
  AskMessage as Message,
  AskNoteRef,
} from "../../src/types/ask";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "de" },
    t: (key: string, params?: { count?: number; defaultValue?: string }) => {
      const code = key.replace("settings.ask.errors.", "");
      if (params?.defaultValue && !(code in en.settings.ask.errors)) {
        return params.defaultValue;
      }
      return params?.count === undefined ? key : `${params.count} ${key}`;
    },
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) =>
    React.createElement("a", { href: to }, children),
}));
vi.mock("@/trpc/react", () => ({
  api: {
    auth: { openWebSession: { useMutation: () => ({ mutate: vi.fn() }) } },
  },
}));

const note = (id: string, title = id, exists = true): AskNoteRef => ({
  id,
  title,
  exists,
});

const onOpenNote = vi.fn();
const onRegenerate = vi.fn();

function renderAnswer(message: Partial<Message>, isLast = true) {
  return render(
    React.createElement(AskMessage, {
      message: {
        id: "m1",
        role: "assistant",
        text: "The answer",
        notes: [],
        sources: [],
        suggestions: [],
        state: "done",
        error: null,
        ...message,
      },
      isLast,
      busy: false,
      onRegenerate,
      onOpenNote,
    }),
  );
}

describe("AskMessage", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows one source as the name of the note", () => {
    renderAnswer({ sources: [note("n1", "Design sync")] });
    fireEvent.click(screen.getByRole("button", { name: /Design sync/ }));
    expect(onOpenNote).toHaveBeenCalledWith("n1");
  });

  it("keeps several sources closed", () => {
    renderAnswer({ sources: [note("n1", "Alpha"), note("n2", "Beta")] });
    const toggle = screen.getByRole("button", {
      name: /2 settings.ask.message.sources/,
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /Beta/ })).toBeNull();

    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: /Beta/ }));
    expect(onOpenNote).toHaveBeenCalledWith("n2");
  });

  it("shows the address of a link before it opens, and links no other scheme", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const url = "https://example.com/?data=secret";
    renderAnswer({
      text: `See [the page](${url}) or [mail](mailto:a@example.com).`,
      sources: [{ url: "https://example.com/event", title: "Launch event" }],
    });
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button", { name: "mail" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "the page" }));
    expect(screen.getByText(url)).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "settings.ask.linkDialog.open" }),
    );
    expect(open).toHaveBeenCalledExactlyOnceWith(url);

    fireEvent.click(screen.getByRole("button", { name: "Launch event" }));
    expect(screen.getByText("https://example.com/event")).toBeTruthy();
  });

  it("shows a deleted or untitled source as text", () => {
    renderAnswer({ sources: [note("n1", "", false)] });
    expect(screen.getByText("settings.notes.untitledTitle")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /untitledTitle/ })).toBeNull();
  });

  it("offers a new answer only on the last answer", () => {
    renderAnswer({}, false);
    expect(
      screen.queryByRole("button", { name: "settings.ask.message.regenerate" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "settings.ask.message.copy" }),
    ).toBeTruthy();
  });

  it("keeps the text of a stopped answer above the Stopped row", () => {
    renderAnswer({ state: "stopped", text: "Half an" });
    expect(screen.getByText("Half an")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe(
      "settings.ask.thread.stopped",
    );
  });

  it("shows Thinking while the answer has no text", () => {
    renderAnswer({ state: "writing", text: "" });
    expect(screen.getByRole("status").textContent).toBe(
      "settings.ask.thread.thinking",
    );
  });

  it("shows the error of a failed answer, with Try again", () => {
    renderAnswer({ state: "failed", text: "", error: { code: "no_tools" } });
    expect(screen.getByText("settings.ask.errors.no_tools")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "settings.ask.message.tryAgain" }),
    );
    expect(onRegenerate).toHaveBeenCalled();
  });

  it.each(["too_long", "cut_short"])(
    "offers a different model for %s",
    (code) => {
      renderAnswer({ state: "failed", text: "Half an", error: { code } });
      expect(screen.getByText("Half an")).toBeTruthy();
      expect(screen.getByRole("link").getAttribute("href")).toBe(
        "/settings/ai-models",
      );
      expect(
        screen.getByRole("button", { name: "settings.ask.message.tryAgain" }),
      ).toBeTruthy();
    },
  );

  it("shows the text of the server only in the language of the app", () => {
    const show = (error: AskError) => {
      cleanup();
      renderAnswer({ state: "failed", text: "", error });
      return screen.getByRole("alert").textContent;
    };
    const retry = "settings.ask.message.tryAgain";
    const plans = "settings.ask.message.plans";
    const german = { locale: "de", message: "Text vom Server." };
    const english = { locale: "en", message: "Text of the server." };

    const code = "NEWER_CODE";
    expect(show({ code, localizedMessage: german })).toBe(
      `Text vom Server.${retry}`,
    );
    expect(show({ code, localizedMessage: english })).toBe(
      `settings.ask.errors.failed${retry}`,
    );
    // Nothing to try again: the limit is for the day.
    expect(show({ code: "QUOTA_EXCEEDED", localizedMessage: german })).toBe(
      `Text vom Server.${plans}`,
    );
    expect(show({ code: "QUOTA_EXCEEDED", localizedMessage: english })).toBe(
      `settings.ask.errors.QUOTA_EXCEEDED${plans}`,
    );
  });

  it("links a question to its notes", () => {
    renderAnswer({
      role: "user",
      text: "Why?",
      notes: [note("n1", "Alpha"), note("n2", "Gone", false)],
    });
    fireEvent.click(screen.getByRole("button", { name: "@Alpha" }));
    expect(onOpenNote).toHaveBeenCalledWith("n1");
    expect(screen.queryByRole("button", { name: "@Gone" })).toBeNull();
    expect(screen.getByText("@Gone")).toBeTruthy();
  });
});
