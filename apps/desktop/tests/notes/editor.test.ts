// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { createElement } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import type { Editor } from "@tiptap/core";
import { mergeNoteDocs } from "@amical/note-doc";
import { NoteEditor } from "@/renderer/main/pages/notes/components/note-editor";
import type { NoteBody } from "@/notes/types";
import { docOf, markdownOf } from "../helpers/note-docs";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const noteId = "11111111-1111-4111-8111-111111111111";
let body: Extract<NoteBody, { status: "ready" }>;
const store = (markdown: string) => {
  body = { status: "ready", noteId, ...docOf(markdown) };
};
const markdown = () => markdownOf(body);

beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  store("");
  window.electronAPI = {
    notes: {
      loadBody: vi.fn(() => ({ ...body })),
      saveBody: vi.fn((_id: string, { state }: { state: Uint8Array }) => {
        body = { ...body, state: mergeNoteDocs(body.state, state).state };
        return { status: "saved" };
      }),
      onBodyChange: vi.fn(() => () => {}),
    },
  } as unknown as typeof window.electronAPI;
});
afterEach(cleanup);

async function openEditor() {
  const onReady = vi.fn();
  const view = render(createElement(NoteEditor, { noteId, onReady }));
  await waitFor(() => expect(onReady).toHaveBeenCalled());
  const element = () =>
    view.container.querySelector<HTMLElement & { editor: Editor }>(
      '[contenteditable="true"]',
    )!;
  return { view, element, editor: () => element().editor };
}
const edit = (change: () => unknown) => act(async () => void change());
const closeWindow = () =>
  act(() => {
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  });
/** Types as a keyboard does, so the shortcuts of the editor run. */
function type(editor: Editor, text: string) {
  for (const character of text) {
    const { from, to } = editor.state.selection;
    const isHandled = editor.view.someProp("handleTextInput", (handle) =>
      handle(editor.view, from, to, character, () => editor.state.tr),
    );
    if (!isHandled) editor.view.dispatch(editor.state.tr.insertText(character));
  }
}
const paste = (element: HTMLElement, content: Record<string, string>) =>
  fireEvent.paste(element, {
    clipboardData: {
      types: Object.keys(content),
      files: [],
      getData: (format: string) => content[format] ?? "",
    },
  });

describe("note editor", () => {
  it("saves an edit and shows it as rich text again", async () => {
    const { view, editor } = await openEditor();
    await edit(() => {
      editor().commands.toggleBold();
      editor().commands.insertContent("Bold 👋");
      editor().commands.toggleBold();
      editor().commands.insertContent(" *literal*");
    });
    await waitFor(() =>
      expect(window.electronAPI.notes.saveBody).toHaveBeenCalledOnce(),
    );
    expect(markdown()).toBe("**Bold 👋** \\*literal\\*\n");
    view.unmount();
    const reopened = await openEditor();
    expect(reopened.element().querySelector("strong")?.textContent).toBe(
      "Bold 👋",
    );
    expect(reopened.element().textContent).toContain("*literal*");
    expect(window.electronAPI.notes.saveBody).toHaveBeenCalledOnce();
  });

  it("cannot be edited after the note was deleted", async () => {
    const { view, element } = await openEditor();
    expect(element()).not.toBeNull();
    const [onChange] = vi.mocked(window.electronAPI.notes.onBodyChange).mock
      .calls[0]!;
    act(() => onChange({ noteId, deleted: true }));
    expect(view.getByRole("alert").textContent).toBe(
      "settings.notes.recovery.deletedNote",
    );
    expect(element()).toBeNull();
  });

  it("does not save when it opens a note", async () => {
    store(
      "# Title\n\nexample.com\n\n- one\n  - nested\n\n- [x] done\n\n```js\nconst a = 1;\n```\n",
    );
    const { view, element } = await openEditor();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(element().querySelector("h1")?.textContent).toBe("Title");
    expect(element().querySelector("pre code .hljs-keyword")).not.toBeNull();
    // Old text gets no links.
    expect(element().querySelector("a")).toBeNull();
    view.unmount();
    expect(window.electronAPI.notes.saveBody).not.toHaveBeenCalled();
  });

  it("saves a waiting edit when the window closes", async () => {
    const { editor } = await openEditor();
    await edit(() => editor().commands.insertContent("closing"));
    expect(window.electronAPI.notes.saveBody).not.toHaveBeenCalled();
    closeWindow();
    expect(markdown()).toBe("closing\n");
  });

  it("does not close the window when a save fails", async () => {
    const { view, editor } = await openEditor();
    await edit(() => editor().commands.insertContent("draft"));
    vi.mocked(window.electronAPI.notes.saveBody).mockReturnValueOnce({
      status: "error",
      message: "disk full",
    });
    const close = new Event("beforeunload", { cancelable: true });
    act(() => void window.dispatchEvent(close));
    expect(close.defaultPrevented).toBe(true);
    expect(view.getByRole("alert").textContent).toBe(
      "settings.notes.recovery.error",
    );
  });

  it("keeps a caret after load so a paste into the focused note lands", async () => {
    // A new note that the user has not clicked in, as with auto-dictate.
    const { editor, element } = await openEditor();
    expect(document.activeElement).toBe(element());
    paste(element(), { "text/plain": "dictated" });
    await waitFor(() => expect(markdown()).toBe("dictated\n"));

    // Another document from another device must not drop the caret either.
    store("from sync\n");
    const [[onBodyChange]] = vi.mocked(window.electronAPI.notes.onBodyChange)
      .mock.calls;
    await edit(() => onBodyChange({ noteId }));
    await waitFor(() => expect(element().textContent).toBe("from sync"));
    await waitFor(() => expect(document.activeElement).toBe(element()));
    // The replaced text must not return via Undo.
    await edit(() => editor().commands.undo());
    expect(element().textContent).toBe("from sync");
    paste(element(), { "text/plain": " again" });
    await waitFor(() => expect(markdown()).toBe("from sync again\n"));
  });

  it("shows a note with unknown blocks, but nobody can edit it", async () => {
    store("From a newer app\n");
    body.isReadOnly = true;
    const view = render(createElement(NoteEditor, { noteId }));
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toBe("settings.notes.recovery.readOnly");
    expect(view.container.querySelector('[contenteditable="true"]')).toBeNull();
    expect(view.container.textContent).toContain("From a newer app");
  });

  it("merges an edit of another window without a save", async () => {
    store("one\n");
    const { element, editor } = await openEditor();
    const other = await openEditor();
    await edit(() => other.editor().commands.insertContent(" two"));
    closeWindow();
    vi.mocked(window.electronAPI.notes.saveBody).mockClear();
    const [[onBodyChange]] = vi.mocked(window.electronAPI.notes.onBodyChange)
      .mock.calls;
    await edit(() => onBodyChange({ noteId }));
    expect(element().textContent).toBe("one two");
    // Undo changes only the text of this window.
    await edit(() => editor().commands.undo());
    expect(element().textContent).toBe("one two");
    closeWindow();
    expect(window.electronAPI.notes.saveBody).not.toHaveBeenCalled();
  });

  it("shows no editor for a note that cannot be converted", () => {
    vi.mocked(window.electronAPI.notes.loadBody).mockReturnValue({
      status: "blocked",
      noteId,
      reason: "Incomplete legacy editor updates",
    });
    const view = render(createElement(NoteEditor, { noteId }));
    expect(view.getByRole("alert").textContent).toBe(
      "settings.notes.recovery.blocked",
    );
    expect(view.container.querySelector("[contenteditable]")).toBeNull();
    expect(window.electronAPI.notes.saveBody).not.toHaveBeenCalled();
  });
});

describe("what the user types and pastes", () => {
  it.each([
    ["see example.com now", "see [example.com](https://example.com) now\n"],
    ["mail a@example.com ", "mail <a@example.com>&#x20;\n"],
    ["(https://example.com/a?b=1). ", null],
    ["a.com,b.com ", "[a.com](https://a.com),[b.com](https://b.com)&#x20;\n"],
    ["[Docs](https://example.com)", "[Docs](https://example.com)\n"],
    ["version 1.2.3 of file.ts ", "version 1.2.3 of file.ts&#x20;\n"],
    ["[] a", "- [ ] a\n"],
    ["[X] b", "- [x] b\n"],
    ["- c", "- c\n"],
    ["## d", "## d\n"],
    ["**e** *f* `g`", "**e** *f* `g`\n"],
    ["3 * 4 * 5 _ 6 _", "3 \\* 4 \\* 5 \\_ 6 \\_\n"],
  ])("types %s", async (typed, expected) => {
    const { editor, element } = await openEditor();
    await edit(() => type(editor(), typed));
    closeWindow();
    if (expected) expect(markdown()).toBe(expected);
    else
      expect(element().querySelector("a")?.getAttribute("href")).toBe(
        "https://example.com/a?b=1",
      );
  });

  it("makes a link of an address before Enter", async () => {
    const { editor, element } = await openEditor();
    await edit(() => type(editor(), "see example.com"));
    fireEvent.keyDown(element(), { key: "Enter" });
    await edit(() => type(editor(), "next"));
    closeWindow();
    expect(markdown()).toBe("see [example.com](https://example.com)\n\nnext\n");
  });

  it("pastes after a line at the end of a note", async () => {
    store("one\n\n***\n");
    const { element } = await openEditor();
    paste(element(), { "text/plain": "dictated" });
    closeWindow();
    expect(markdown()).toBe("one\n\n***\n\ndictated\n");
  });

  it("replaces the selected text with a pasted address", async () => {
    store("one\n");
    const { element, editor } = await openEditor();
    await edit(() => editor().commands.selectAll());
    paste(element(), { "text/plain": "example.com" });
    closeWindow();
    expect(markdown()).toBe("[example.com](https://example.com)\n");
  });

  it("keeps the address of a pasted link", async () => {
    const { element } = await openEditor();
    paste(element(), {
      "text/html": '<p><a href="https://example.com/long">example.com</a></p>',
      "text/plain": "example.com",
    });
    closeWindow();
    expect(markdown()).toBe("[example.com](https://example.com/long)\n");
  });

  it("keeps pasted characters and makes links of addresses", async () => {
    const { element } = await openEditor();
    paste(element(), { "text/plain": "**a** www.example.com # b" });
    closeWindow();
    expect(markdown()).toBe(
      "\\*\\*a\\*\\* [www.example.com](https://www.example.com) # b\n",
    );
  });

  it("does not keep unsafe links and unknown styles of pasted text", async () => {
    const { element } = await openEditor();
    paste(element(), {
      "text/html":
        '<p><a href="javascript:alert(1)">unsafe</a> <u>under</u> <b style="color:red">bold</b></p>',
      "text/plain": "unsafe under bold",
    });
    closeWindow();
    expect(element().querySelector("a")).toBeNull();
    expect(markdown()).toBe("unsafe under **bold**\n");
  });

  it("keeps Tab in the editor", async () => {
    store("- one\n- two\n");
    const { element, editor } = await openEditor();
    const press = (shiftKey = false) =>
      fireEvent.keyDown(element(), { key: "Tab", shiftKey });
    expect(press()).toBe(false);
    closeWindow();
    expect(markdown()).toBe("- one\n  - two\n");
    // The first item cannot move, but the focus stays.
    press(true);
    expect(press(true)).toBe(false);
    await edit(() => editor().commands.setContent("<p>text</p>"));
    expect(press(true)).toBe(false);
  });
});
