// @vitest-environment jsdom

import React from "react";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  AskField,
  type AskDraft,
} from "../../src/renderer/main/components/ask/ask-field";

const NOTES = [
  { id: "n1", title: "Weekly sync" },
  { id: "n2", title: "Weekend plan" },
  { id: "n3", title: "" },
  { id: "x1", title: "Extra" },
];

vi.mock("@/trpc/react", () => ({
  api: { notes: { searchNotes: { useQuery: () => ({ data: NOTES }) } } },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: { title?: string }) =>
      params?.title ? `${key}:${params.title}` : key,
  }),
}));

const OPEN_NOTE = { id: "open", title: "Open note" };
const props = () => ({
  variant: "dock" as const,
  busy: false,
  canSend: true,
  note: OPEN_NOTE as typeof OPEN_NOTE | null,
  openNoteId: "open",
  draftRef: { current: [] as AskDraft },
  onSend: vi.fn(async () => true),
  onStop: vi.fn(),
  onRemoveNote: vi.fn(),
  onRestoreNote: vi.fn(),
});

const field = () => screen.getByRole("textbox");
const chipIds = () =>
  [...field().querySelectorAll<HTMLElement>("[data-note-id]")].map(
    (chip) => chip.dataset.noteId,
  );

/** Types at the end of the field. jsdom has no editing of its own. */
function type(text: string) {
  field().append(text);
  fireEvent.input(field());
}

const key = (name: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(field(), { key: name, ...init });

describe("AskField", () => {
  beforeEach(() => {
    document.execCommand = vi.fn();
  });
  afterEach(cleanup);

  it("shows the open note as a chip that the user can remove", () => {
    const p = props();
    render(React.createElement(AskField, p));
    expect(chipIds()).toEqual(["open"]);

    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.ask.field.removeNote:Open note",
      }),
    );
    expect(chipIds()).toEqual([]);
    expect(p.onRemoveNote).toHaveBeenCalled();
  });

  it("tags a note from the @ menu", () => {
    const p = props();
    render(React.createElement(AskField, p));
    type("compare @");
    // A note with no title and no text.
    expect(screen.getByText("settings.notes.untitledTitle")).toBeTruthy();

    type("wee");
    expect(screen.getByText("Weekly sync")).toBeTruthy();
    expect(screen.getByText("Weekend plan")).toBeTruthy();
    expect(screen.queryByText("Extra")).toBeNull();

    key("ArrowDown");
    key("Enter");
    expect(chipIds()).toEqual(["open", "n2"]);
    expect(field().textContent).not.toContain("@wee");
    expect(p.onSend).not.toHaveBeenCalled();
    expect(p.draftRef.current).toContainEqual({
      id: "n2",
      title: "Weekend plan",
    });
  });

  it("closes the @ menu on Escape, before anything else gets the key", () => {
    const onPanelKey = vi.fn();
    render(
      React.createElement(
        "div",
        { onKeyDown: onPanelKey },
        React.createElement(AskField, props()),
      ),
    );
    type("@wee");
    key("Escape");
    expect(screen.queryByText("Weekly sync")).toBeNull();
    expect(onPanelKey).not.toHaveBeenCalled();

    key("Escape");
    expect(onPanelKey).toHaveBeenCalled();
  });

  it("restores the chip of the open note when the user tags that note", () => {
    const p = { ...props(), note: null };
    NOTES.push({ id: "open", title: "Open note" });
    render(React.createElement(AskField, p));
    type("@open");
    key("Enter");
    NOTES.pop();
    expect(p.onRestoreNote).toHaveBeenCalled();
    expect(chipIds()).toEqual([]);
  });

  it("removes a full chip with Backspace", () => {
    const p = props();
    render(React.createElement(AskField, p));
    const el = field();
    const range = document.createRange();
    range.setStart(el, 1);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);

    key("Backspace");
    expect(chipIds()).toEqual([]);
    expect(p.onRemoveNote).toHaveBeenCalled();
  });

  it("pastes plain text only", () => {
    render(React.createElement(AskField, props()));
    const paste = createEvent.paste(field(), {
      clipboardData: {
        getData: (type: string) =>
          type === "text/plain" ? "one\ntwo" : "<b>one</b>",
      },
    });
    fireEvent(field(), paste);
    expect(paste.defaultPrevented).toBe(true);
    expect(vi.mocked(document.execCommand).mock.calls).toEqual([
      ["insertText", false, "one"],
      ["insertLineBreak"],
      ["insertText", false, "two"],
    ]);
  });

  it("sends the text with the tagged notes, then empties the field", async () => {
    const p = { ...props(), draftRef: { current: ["and ", NOTES[0], " now"] } };
    render(React.createElement(AskField, p));
    expect(chipIds()).toEqual(["open", "n1"]);

    // Enter that accepts a word of an input method does not send.
    key("Enter", { isComposing: true });
    expect(p.onSend).not.toHaveBeenCalled();

    await act(async () => void key("Enter"));
    expect(p.onSend).toHaveBeenCalledWith("and Weekly sync now", [
      { id: "n1", title: "Weekly sync" },
    ]);
    expect(chipIds()).toEqual(["open"]);
    expect(field().textContent?.trim()).toBe("Open note");
    expect(p.draftRef.current.join("").trim()).toBe("");
  });

  it("keeps the content when the question does not go out", async () => {
    const p = { ...props(), onSend: vi.fn(async () => false) };
    render(React.createElement(AskField, p));
    type("hello");
    await act(async () => void key("Enter"));
    expect(field().textContent).toContain("hello");
  });

  it("does not send while no model can answer", () => {
    const p = { ...props(), canSend: false };
    render(React.createElement(AskField, p));
    type("hello");
    key("Enter");
    expect(p.onSend).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole("button", { name: "settings.ask.field.send" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });
});
