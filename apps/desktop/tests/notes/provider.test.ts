import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { mergeNoteDocs, noteDocToMarkdown } from "@amical/note-doc";
import * as Y from "yjs";
import { NoteDocProvider } from "@/renderer/main/providers/note-doc-provider";
import type { ElectronAPI } from "@/types/electron-api";
import type { NoteBodyChange, NoteDocState } from "@/notes/types";
import { docOf, paragraphOf, readyBody, retypeDoc } from "../helpers/note-docs";

const noteId = "11111111-1111-4111-8111-111111111111";
let stored: NoteDocState, deleted: boolean;
let listeners: Set<(change: NoteBodyChange) => void>;
let api: ElectronAPI["notes"];

const markdown = () => noteDocToMarkdown(stored.state);
const emit = (change: NoteBodyChange) => listeners.forEach((fn) => fn(change));
const open = () => new NoteDocProvider(readyBody(api.loadBody(noteId)), api);
const shown = (provider: NoteDocProvider) =>
  noteDocToMarkdown(Y.encodeStateAsUpdate(provider.doc));
const addLine = (provider: NoteDocProvider, text: string) =>
  provider.doc.getXmlFragment("default").push([paragraphOf(text)]);

beforeEach(() => {
  vi.useFakeTimers();
  stored = docOf("original\n");
  deleted = false;
  listeners = new Set();
  api = {
    loadBody: vi.fn<ElectronAPI["notes"]["loadBody"]>(() =>
      deleted
        ? { status: "deleted", noteId }
        : { status: "ready", noteId, ...stored },
    ),
    saveBody: vi.fn<ElectronAPI["notes"]["saveBody"]>((_id, doc) => {
      if (deleted) return { status: "deleted" };
      if (doc.docId === stored.docId)
        stored = {
          ...stored,
          state: mergeNoteDocs(stored.state, doc.state).state,
        };
      return { status: "saved" };
    }),
    onBodyChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
});
afterEach(() => vi.useRealTimers());

describe("document of an open editor", () => {
  it("saves quick edits once, and saves before it closes", () => {
    const provider = open();
    addLine(provider, "older");
    addLine(provider, "newer");
    expect(api.saveBody).not.toHaveBeenCalled();
    provider.destroy();
    expect(markdown()).toBe("original\n\nolder\n\nnewer\n");
    vi.runAllTimers();
    expect(api.saveBody).toHaveBeenCalledTimes(1);
  });

  it("keeps the edits of two windows", () => {
    const first = open(),
      second = open();
    const status = vi.fn();
    first.onStatus = status;
    addLine(first, "first window");
    addLine(second, "second window");
    second.flush();
    emit({ noteId });
    vi.runAllTimers();
    emit({ noteId });
    expect(markdown()).toContain("first window");
    expect(markdown()).toContain("second window");
    expect(shown(first)).toBe(markdown());
    expect(shown(second)).toBe(markdown());
    expect(status).toHaveBeenLastCalledWith(false, null);
    // A merge is not an edit, so nothing was saved again.
    expect(api.saveBody).toHaveBeenCalledTimes(2);
    first.destroy();
    second.destroy();
  });

  it("saves the last words of a replaced document, then opens the new one", () => {
    const provider = open();
    const oldDoc = provider.doc;
    const { docId } = stored;
    provider.onDoc = vi.fn();
    addLine(provider, "last words");
    stored = docOf("from another device\n");
    emit({});
    expect(api.saveBody).toHaveBeenCalledOnce();
    expect(vi.mocked(api.saveBody).mock.calls[0][1].docId).toBe(docId);
    expect(provider.onDoc).toHaveBeenCalledOnce();
    expect(provider.doc).not.toBe(oldDoc);
    expect(shown(provider)).toBe("from another device\n");
    provider.destroy();
    expect(api.saveBody).toHaveBeenCalledOnce();
  });

  it("merges other edits only after a composition", () => {
    const provider = open();
    provider.startComposition();
    const other = open();
    addLine(other, "other window");
    other.destroy();
    emit({ noteId });
    provider.endComposition();
    // The next character of the same word starts at once.
    provider.startComposition();
    vi.advanceTimersByTime(1000);
    expect(shown(provider)).toBe("original\n");
    provider.endComposition();
    vi.advanceTimersByTime(1000);
    expect(shown(provider)).toBe("original\n\nother window\n");
    provider.destroy();
  });

  it("opens a document again that the editor cannot show", () => {
    const provider = open();
    provider.onDoc = vi.fn();
    retypeDoc(provider.doc, "- item\n");
    const list = provider.doc.getXmlFragment("default").get(0) as Y.XmlElement;
    list.delete(0, 1);
    provider.reopen();
    expect(provider.onDoc).toHaveBeenCalledOnce();
    expect(shown(provider)).toBe(markdown());
    provider.destroy();
  });

  it.each(["an edit", "no edit"])(
    "never saves a deleted note with %s, even on close",
    (name) => {
      const provider = open();
      if (name === "an edit") addLine(provider, "late");
      deleted = true;
      emit({ noteId, deleted: true });
      addLine(provider, "later");
      expect(provider.flush()).toBe(true);
      provider.destroy();
      vi.runAllTimers();
      expect(api.saveBody).not.toHaveBeenCalled();
    },
  );

  it("keeps failed writes pending and retries on flush", () => {
    const provider = open();
    vi.mocked(api.saveBody).mockImplementationOnce(() => {
      throw new Error("disk unavailable");
    });
    addLine(provider, "draft");
    expect(provider.flush()).toBe(false);
    expect(markdown()).toBe("original\n");
    expect(provider.flush()).toBe(true);
    expect(markdown()).toBe("original\n\ndraft\n");
    provider.destroy();
  });

  it("clears a temporary read error after the next successful refresh", () => {
    const provider = open();
    const status = vi.fn();
    provider.onStatus = status;
    vi.mocked(api.loadBody).mockImplementationOnce(() => {
      throw new Error("temporary read failure");
    });
    emit({ noteId });
    expect(status).toHaveBeenLastCalledWith(false, "error");
    emit({ noteId });
    expect(status).toHaveBeenLastCalledWith(false, null);
    expect(api.saveBody).not.toHaveBeenCalled();
    provider.destroy();
  });
});
