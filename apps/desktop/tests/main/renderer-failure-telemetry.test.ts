import { EventEmitter } from "node:events";
import { app, BrowserWindow } from "electron";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { installRendererFailureTelemetry } from "../../src/main/telemetry/renderer-failure-telemetry";
import { saveInputTrace } from "../../src/main/telemetry/input-trace";
import type { WindowManager } from "../../src/main/core/window-manager";
import type { TelemetryService } from "../../src/services/telemetry-service";

vi.mock("../../src/main/telemetry/input-trace", () => ({
  saveInputTrace: vi.fn(),
}));

function listenerFor(emitterOn: ReturnType<typeof vi.fn>, eventName: string) {
  const call = emitterOn.mock.calls.find(([event]) => event === eventName);
  if (!call) throw new Error(`Missing ${eventName} listener`);
  return call[1] as (...args: unknown[]) => void;
}

function fakeWindows(surface: "main" | "widget", window: BrowserWindow) {
  return Object.assign(new EventEmitter(), {
    getMainWindow: () => (surface === "main" ? window : null),
    getWidgetWindow: () => (surface === "widget" ? window : null),
    getNotesWindow: () => null,
    getOnboardingWindow: () => null,
  });
}

describe("renderer failure telemetry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports Electron failures without changing the window", () => {
    const window = new BrowserWindow();
    const windows = fakeWindows("main", window);

    const captureException = vi.fn();
    installRendererFailureTelemetry(
      windows as unknown as WindowManager,
      { captureException } as unknown as TelemetryService,
      vi.fn(),
    );

    windows.emit("window-created", window);

    const webContentsOn = window.webContents.on as ReturnType<typeof vi.fn>;
    listenerFor(webContentsOn, "preload-error")(
      {},
      "/Applications/Amical/preload.js",
      new Error("preload failed"),
    );
    listenerFor(webContentsOn, "did-fail-load")(
      {},
      -105,
      "NAME_NOT_RESOLVED",
      "https://private.example/path",
      true,
      1,
      2,
    );
    listenerFor(webContentsOn, "did-fail-load")(
      {},
      -3,
      "ABORTED",
      "https://ignored.example",
      true,
      1,
      2,
    );
    listenerFor(webContentsOn, "did-fail-load")(
      {},
      -105,
      "NAME_NOT_RESOLVED",
      "https://ignored.example",
      false,
      1,
      2,
    );

    listenerFor(webContentsOn, "render-process-gone")(
      {},
      {
        reason: "crashed",
        exitCode: 9,
      },
    );
    listenerFor(webContentsOn, "render-process-gone")(
      {},
      {
        reason: "clean-exit",
        exitCode: 0,
      },
    );

    expect(captureException).toHaveBeenCalledTimes(3);
    expect(captureException).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ message: "preload failed" }),
      {
        error_context: "renderer_preload_failed",
        runtime: "main",
        surface: "main",
      },
    );
    expect(captureException).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ name: "RendererLoadError" }),
      {
        error_context: "renderer_load_failed",
        runtime: "main",
        surface: "main",
        error_code: -105,
        error_description: "NAME_NOT_RESOLVED",
      },
    );
    expect(captureException).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ name: "RendererProcessGoneError" }),
      {
        error_context: "renderer_process_gone",
        runtime: "main",
        surface: "main",
        reason: "crashed",
        exit_code: 9,
      },
    );
    expect(window.reload).toBeUndefined();
  });

  it("reports an unresponsive page and whether its renderer still runs", async () => {
    vi.useFakeTimers();
    const window = new BrowserWindow();
    const windows = fakeWindows("widget", window);
    const captureExceptionOnce = vi.fn();
    const onWidgetInputLost = vi.fn();
    installRendererFailureTelemetry(
      windows as unknown as WindowManager,
      { captureExceptionOnce } as unknown as TelemetryService,
      onWidgetInputLost,
    );
    windows.emit("window-created", window);

    const contents = window.webContents as unknown as {
      on: ReturnType<typeof vi.fn>;
      executeJavaScript: ReturnType<typeof vi.fn>;
    };
    const onUnresponsive = listenerFor(contents.on, "unresponsive");

    // The page runs scripts: only its input is stuck.
    vi.advanceTimersByTime(5_000);
    onUnresponsive();
    await vi.advanceTimersByTimeAsync(0);
    expect(onWidgetInputLost).toHaveBeenCalledOnce();

    // The page's main thread is busy: the ping gets no answer.
    contents.executeJavaScript.mockReturnValueOnce(new Promise(() => {}));
    onUnresponsive();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(captureExceptionOnce).toHaveBeenNthCalledWith(
      1,
      "renderer_unresponsive:widget:true",
      expect.objectContaining({ name: "RendererUnresponsiveError" }),
      {
        error_context: "renderer_unresponsive",
        runtime: "main",
        surface: "widget",
        renderer_alive: true,
        uptime_ms: 5_000,
      },
    );
    expect(captureExceptionOnce).toHaveBeenNthCalledWith(
      2,
      "renderer_unresponsive:widget:false",
      expect.objectContaining({ name: "RendererUnresponsiveError" }),
      expect.objectContaining({ renderer_alive: false, uptime_ms: 6_000 }),
    );
    // Only the page that runs but gets no input saves the input trace and
    // asks for a reload.
    expect(saveInputTrace).toHaveBeenCalledOnce();
    expect(saveInputTrace).toHaveBeenCalledWith("unresponsive");
    expect(onWidgetInputLost).toHaveBeenCalledOnce();
  });

  it("asks for a reload of the widget only", async () => {
    const window = new BrowserWindow();
    const windows = fakeWindows("main", window);
    const captureExceptionOnce = vi.fn();
    const onWidgetInputLost = vi.fn();
    installRendererFailureTelemetry(
      windows as unknown as WindowManager,
      { captureExceptionOnce } as unknown as TelemetryService,
      onWidgetInputLost,
    );
    windows.emit("window-created", window);

    const webContentsOn = window.webContents.on as ReturnType<typeof vi.fn>;
    listenerFor(webContentsOn, "unresponsive")();
    await vi.waitFor(() => expect(captureExceptionOnce).toHaveBeenCalled());

    expect(onWidgetInputLost).not.toHaveBeenCalled();
  });

  it("reports non-clean Electron child-process failures", () => {
    const windows = new EventEmitter() as unknown as WindowManager;
    const captureException = vi.fn();
    installRendererFailureTelemetry(
      windows,
      { captureException } as unknown as TelemetryService,
      vi.fn(),
    );

    const appOn = app.on as unknown as ReturnType<typeof vi.fn>;
    const listener = listenerFor(appOn, "child-process-gone");
    listener(
      {},
      {
        type: "GPU",
        reason: "oom",
        exitCode: 15,
        name: "GPU Process",
      },
    );
    listener(
      {},
      {
        type: "Utility",
        reason: "clean-exit",
        exitCode: 0,
      },
    );

    expect(captureException).toHaveBeenCalledOnce();
    expect(captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: "ElectronChildProcessGoneError" }),
      {
        error_context: "electron_child_process_gone",
        runtime: "main",
        surface: "app",
        process_type: "GPU",
        process_name: "GPU Process",
        reason: "oom",
        exit_code: 15,
      },
    );
  });
});
