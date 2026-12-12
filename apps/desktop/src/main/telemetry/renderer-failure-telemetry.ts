import { app, type BrowserWindow, type WebContents } from "electron";
import type { WindowManager } from "../core/window-manager";
import type { TelemetryService } from "../../services/telemetry-service";
import { logger } from "../logger";
import { saveInputTrace } from "./input-trace";

type WindowSurface =
  | "main"
  | "widget"
  | "notes"
  | "noteRecording"
  | "onboarding"
  | "unknown";

const RENDERER_PING_TIMEOUT_MS = 1_000;

/** True when the page's main thread runs a script within the timeout. */
function pingRenderer(contents: WebContents): Promise<boolean> {
  return Promise.race([
    contents.executeJavaScript("true").then(
      () => true,
      () => false,
    ),
    new Promise<boolean>((resolve) =>
      setTimeout(() => resolve(false), RENDERER_PING_TIMEOUT_MS),
    ),
  ]);
}

function getWindowSurface(
  windowManager: WindowManager,
  window: BrowserWindow,
): WindowSurface {
  if (windowManager.getMainWindow() === window) return "main";
  if (windowManager.getWidgetWindow() === window) return "widget";
  if (windowManager.getNotesWindow() === window) return "notes";
  if (windowManager.getNoteRecordingWindow() === window) return "noteRecording";
  if (windowManager.getOnboardingWindow() === window) return "onboarding";
  return "unknown";
}

function namedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

export function installRendererFailureTelemetry(
  windowManager: WindowManager,
  telemetryService: TelemetryService,
  onWidgetInputLost: () => void,
): void {
  const onWindowCreated = (window: BrowserWindow): void => {
    const surface = getWindowSurface(windowManager, window);
    const contents = window.webContents;
    const createdAt = Date.now();

    const onPreloadError = (
      _event: Electron.Event,
      _preloadPath: string,
      error: Error,
    ): void => {
      telemetryService.captureException(error, {
        error_context: "renderer_preload_failed",
        runtime: "main",
        surface,
      });
    };
    const onDidFailLoad = (
      _event: Electron.Event,
      errorCode: number,
      errorDescription: string,
      _validatedURL: string,
      isMainFrame: boolean,
    ): void => {
      if (!isMainFrame || errorCode === -3) return;
      telemetryService.captureException(
        namedError("RendererLoadError", "Renderer failed to load"),
        {
          error_context: "renderer_load_failed",
          runtime: "main",
          surface,
          error_code: errorCode,
          error_description: errorDescription,
        },
      );
    };
    const onRenderProcessGone = (
      _event: Electron.Event,
      details: Electron.RenderProcessGoneDetails,
    ): void => {
      if (details.reason === "clean-exit") return;
      telemetryService.captureException(
        namedError("RendererProcessGoneError", "Renderer process gone"),
        {
          error_context: "renderer_process_gone",
          runtime: "main",
          surface,
          reason: details.reason,
          exit_code: details.exitCode,
        },
      );
    };
    // Electron fires this when a visible page does not ack an input event for
    // about 15 s, and again for each later stuck input. renderer_alive tells a
    // busy page (no answer) from a page that runs but gets no input (its input
    // channel is closed).
    const onUnresponsive = async (): Promise<void> => {
      const rendererAlive = await pingRenderer(contents);
      if (rendererAlive) void saveInputTrace("unresponsive");
      const details = {
        surface,
        renderer_alive: rendererAlive,
        uptime_ms: Date.now() - createdAt,
      };
      logger.main.warn("Renderer unresponsive", details);
      telemetryService.captureExceptionOnce(
        `renderer_unresponsive:${surface}:${rendererAlive}`,
        namedError("RendererUnresponsiveError", "Renderer unresponsive"),
        { error_context: "renderer_unresponsive", runtime: "main", ...details },
      );
      if (rendererAlive && surface === "widget") onWidgetInputLost();
    };
    contents.on("preload-error", onPreloadError);
    contents.on("did-fail-load", onDidFailLoad);
    contents.on("render-process-gone", onRenderProcessGone);
    contents.on("unresponsive", onUnresponsive);
  };

  const onChildProcessGone = (
    _event: Electron.Event,
    details: Electron.Details,
  ): void => {
    if (details.reason === "clean-exit") return;
    telemetryService.captureException(
      namedError(
        "ElectronChildProcessGoneError",
        "Electron child process gone",
      ),
      {
        error_context: "electron_child_process_gone",
        runtime: "main",
        surface: "app",
        process_type: details.type,
        process_name: details.name ?? details.serviceName ?? "unknown",
        reason: details.reason,
        exit_code: details.exitCode,
      },
    );
  };

  windowManager.on("window-created", onWindowCreated);
  app.on("child-process-gone", onChildProcessGone);
}
