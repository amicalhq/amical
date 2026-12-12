import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import { NoteRecordingWindowController } from "../../src/main/core/windows/note-recording-window-controller";

describe("note recording window", () => {
  let created: BrowserWindow[];
  let closing: BrowserWindow[];
  let controller: NoteRecordingWindowController;

  beforeEach(() => {
    vi.useFakeTimers();
    created = [];
    closing = [];
    controller = new NoteRecordingWindowController({
      onWindowCreated: (window) => created.push(window),
      onWindowClosing: (window) => closing.push(window),
      preloadPath: "preload.js",
      filePath: "note-recording.html",
      mainWindowViteDevServerUrl: undefined,
    });
  });
  afterEach(() => {
    controller.close();
    vi.useRealTimers();
  });

  it("shows without the focus", () => {
    controller.show();
    const [window] = created;
    const show = vi.spyOn(window, "show");
    const focus = vi.spyOn(window, "focus");
    expect(window.isVisible()).toBe(false);
    window.emit("ready-to-show");
    expect(window.isVisible()).toBe(true);
    expect(show).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();

    // One window, also when the recording is reported again.
    controller.show();
    expect(created).toHaveLength(1);
  });

  it("closes when the recording is done", () => {
    controller.show();
    let done = false;
    controller.closeWhen(() => done);
    vi.advanceTimersByTime(2000);
    expect(closing).toEqual([]);
    done = true;
    vi.advanceTimersByTime(500);
    expect(closing).toEqual(created);
    expect(controller.getWindow()).toBeNull();
  });

  it("closes after 10 s when the recording does not get done", () => {
    controller.show();
    controller.closeWhen(() => false);
    vi.advanceTimersByTime(9000);
    expect(closing).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(closing).toEqual(created);
  });

  it("stays for a recording that starts while the last one finishes", () => {
    controller.show();
    controller.closeWhen(() => false);
    controller.show();
    vi.advanceTimersByTime(60_000);
    expect(created).toHaveLength(1);
    expect(closing).toEqual([]);
  });
});
