import { BrowserWindow, screen } from "electron";

const WIDTH = 340;
const HEIGHT = 184;
const EDGE_MARGIN = 16;
const FINISH_POLL_MS = 500;
const FINISH_MAX_MS = 10_000;

interface NoteRecordingWindowControllerOptions {
  onWindowCreated: (window: BrowserWindow) => void;
  onWindowClosing: (window: BrowserWindow) => void;
  preloadPath: string;
  filePath: string;
  mainWindowViteDevServerUrl: string | undefined;
}

/** The floating window of a note recording. It never takes the focus. */
export class NoteRecordingWindowController {
  private window: BrowserWindow | null = null;
  private finishTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: NoteRecordingWindowControllerOptions) {}

  show(): void {
    this.clearFinishTimer();
    if (this.window) return;

    const window = new BrowserWindow({
      show: false,
      ...this.bounds(),
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      // A click on the window must not activate the app.
      ...(process.platform === "darwin" && { type: "panel" }),
      webPreferences: {
        preload: this.options.preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
      },
    });
    this.window = window;

    // Like the dictation widget: above full-screen apps, on every Space.
    window.setAlwaysOnTop(true, "screen-saver", 1);
    if (process.platform === "darwin") {
      window.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
      window.setHiddenInMissionControl(true);
    }

    window.once("ready-to-show", () => window.showInactive());
    window.on("close", () => this.options.onWindowClosing(window));
    window.on("closed", () => {
      this.window = null;
    });

    if (this.options.mainWindowViteDevServerUrl) {
      const devUrl = new URL(this.options.mainWindowViteDevServerUrl);
      devUrl.pathname = "note-recording.html";
      void window.loadURL(devUrl.toString());
    } else {
      void window.loadFile(this.options.filePath);
    }
    this.options.onWindowCreated(window);
  }

  /**
   * Capture has ended: closes the window when isDone() is true, and after
   * FINISH_MAX_MS also when it is not. A new show() keeps the window.
   */
  closeWhen(isDone: () => boolean): void {
    this.clearFinishTimer();
    const deadline = Date.now() + FINISH_MAX_MS;
    this.finishTimer = setInterval(() => {
      if (isDone() || Date.now() >= deadline) this.close();
    }, FINISH_POLL_MS);
  }

  close(): void {
    this.clearFinishTimer();
    this.window?.close();
  }

  getWindow(): BrowserWindow | null {
    return this.window;
  }

  /** The top right corner of the display that has the pointer. */
  private bounds(): Electron.Rectangle {
    const { workArea } = screen.getDisplayNearestPoint(
      screen.getCursorScreenPoint(),
    );
    return {
      x: workArea.x + workArea.width - WIDTH - EDGE_MARGIN,
      y: workArea.y + EDGE_MARGIN,
      width: WIDTH,
      height: HEIGHT,
    };
  }

  private clearFinishTimer(): void {
    if (this.finishTimer) clearInterval(this.finishTimer);
    this.finishTimer = null;
  }
}
