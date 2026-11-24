import {
  BrowserWindow,
  screen,
  systemPreferences,
  app,
  nativeTheme,
} from "electron";
import path from "node:path";
import { logger } from "../logger";
import type { SettingsService } from "../../services/settings-service";
import { openExternalLinksInBrowser } from "./windows/external-links";
import { NotesWindowController } from "./windows/notes-window-controller";
import { EventEmitter } from "events";
import { Effect, Layer } from "effect";
import { WindowManagerTag, SettingsServiceTag } from "../runtime/tags";
import { up } from "../runtime/layer-helpers";

const WIDGET_TEMPORARY_HIDE_MS = 60 * 60 * 1000;
const WIDGET_HIDE_CHECK_INTERVAL_MS = 30 * 1000;

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string;
declare const MAIN_WINDOW_VITE_NAME: string;
declare const WIDGET_WINDOW_VITE_NAME: string;
declare const NOTES_WIDGET_WINDOW_VITE_NAME: string;
declare const ONBOARDING_WINDOW_VITE_NAME: string;

interface WindowManagerEvents {
  // Emitted synchronously at the statements where windows are created and
  // where their "close" fires (pre-destruction, so the window is still
  // live). The tRPC handler layer subscribes for attach/detach.
  "window-created": (window: BrowserWindow) => void;
  "window-closing": (window: BrowserWindow) => void;
  // "Hide widget for 1 hour" started (true) or ended (false).
  "widget-temporary-hide-changed": (hidden: boolean) => void;
}

// The widget shape is an X11 feature. A native Wayland run keeps the full
// window. Electron's default ("auto") uses Wayland on a Wayland session.
function linuxWidgetUsesX11(): boolean {
  const ozone = app.commandLine.getSwitchValue("ozone-platform");
  if (ozone === "x11") return true;
  if (ozone === "wayland") return false;
  return !(
    process.env.XDG_SESSION_TYPE === "wayland" && process.env.WAYLAND_DISPLAY
  );
}

export class WindowManager extends EventEmitter {
  private static readonly WIDGET_MAX_WIDTH = 640 as const;
  private static readonly WIDGET_MAX_HEIGHT = 320 as const;
  private mainWindow: BrowserWindow | null = null;
  private widgetWindow: BrowserWindow | null = null;
  private notesWindowController: NotesWindowController;
  private onboardingWindow: BrowserWindow | null = null;
  private widgetDisplayId: number | null = null;
  // Linux: the last pass-through state the widget renderer asked for, and the
  // rectangles of the pill and any notification card in the widget window (see
  // applyLinuxWidgetShape).
  private widgetIgnoresMouse = false;
  private widgetHitAreas: Electron.Rectangle[] = [];
  private cursorPollingInterval: NodeJS.Timeout | null = null;
  private themeListenerSetup: boolean = false;
  // "Hide widget for 1 hour": a wall-clock deadline (a timer alone would not
  // count time while the computer sleeps) and the interval that checks it.
  private widgetHiddenUntil: number | null = null;
  private widgetHideCheckInterval: NodeJS.Timeout | null = null;

  // On Windows, inset from all edges to allow taskbar auto-hide detection
  private readonly widgetEdgeInset = process.platform === "win32" ? 4 : 0;

  /**
   * Get the correct traffic light position based on macOS version.
   * macOS Tahoe (26+) has larger, redesigned traffic light buttons as part of
   * the "Liquid Glass" design language that require a different y-offset.
   * Electron does not handle this automatically - apps must detect OS version.
   * See: https://github.com/microsoft/vscode/pull/280593
   */
  private getTrafficLightPosition(): { x: number; y: number } {
    if (process.platform !== "darwin") {
      return { x: 20, y: 16 }; // Not used on non-macOS, but return default
    }

    // process.getSystemVersion() returns marketing version (e.g., "26.0.0")
    // vs os.release() which returns Darwin kernel version (e.g., "25.1.0")
    const systemVersion = process.getSystemVersion();
    const majorVersion = parseInt(systemVersion.split(".")[0], 10);
    const isTahoeOrLater = majorVersion >= 26;

    return { x: 16, y: 16 };
  }

  /** Calculate widget default bounds with edge inset applied for taskbar auto-hide */
  private getWidgetDefaultBounds(
    workArea: Electron.Rectangle,
  ): Electron.Rectangle {
    const inset = this.widgetEdgeInset;
    const maxWidth = Math.max(0, workArea.width - inset * 2);
    const maxHeight = Math.max(0, workArea.height - inset * 2);
    const width = Math.min(WindowManager.WIDGET_MAX_WIDTH, maxWidth);
    const height = Math.min(WindowManager.WIDGET_MAX_HEIGHT, maxHeight);
    const x = workArea.x + Math.round((workArea.width - width) / 2);
    const y = workArea.y + workArea.height - height - inset;

    return {
      x,
      y,
      width,
      height,
    };
  }

  private getActiveWidgetDisplayWorkArea(): Electron.Rectangle {
    const allDisplays = screen.getAllDisplays();
    const trackedDisplay = this.widgetDisplayId
      ? allDisplays.find((display) => display.id === this.widgetDisplayId)
      : null;

    if (trackedDisplay) {
      return trackedDisplay.workArea;
    }

    const cursorDisplay = screen.getDisplayNearestPoint(
      screen.getCursorScreenPoint(),
    );
    this.widgetDisplayId = cursorDisplay.id;
    return cursorDisplay.workArea;
  }

  /**
   * The manager's layer: CONSTRUCTION only — no windows are opened here.
   * Window-creation policy (onboarding vs main, widget) stays imperative in
   * AppManager after the graph builds, so window timing is unchanged, and
   * AppManager keeps calling cleanup() in its own teardown order (no release
   * registered here). Composed into AppLive by src/main/runtime/layers.ts.
   */
  static readonly Live: Layer.Layer<
    WindowManagerTag,
    never,
    SettingsServiceTag
  > = Layer.effect(
    WindowManagerTag,
    Effect.gen(function* () {
      const settingsService = yield* SettingsServiceTag;
      const manager = new WindowManager(settingsService);
      up("windowManager");
      return manager;
    }),
  );

  // Typed event emitter surface (see WindowManagerEvents).
  on<U extends keyof WindowManagerEvents>(
    event: U,
    listener: WindowManagerEvents[U],
  ): this {
    return super.on(event, listener);
  }

  emit<U extends keyof WindowManagerEvents>(
    event: U,
    ...args: Parameters<WindowManagerEvents[U]>
  ): boolean {
    return super.emit(event, ...args);
  }

  // Construction goes through Live: the graph is the only thing that may
  // build this manager, which also makes single-construction structural.
  private constructor(private settingsService: SettingsService) {
    super();
    this.notesWindowController = new NotesWindowController({
      settingsService: this.settingsService,
      onWindowCreated: (window) => this.emit("window-created", window),
      onWindowClosing: (window) => this.emit("window-closing", window),
      getWidgetWindow: () => this.widgetWindow,
      getActiveWidgetDisplayWorkArea: () =>
        this.getActiveWidgetDisplayWorkArea(),
      setWidgetIgnoreMouseEvents: (ignore) =>
        this.setWidgetIgnoreMouseEvents(ignore),
      getWidgetEdgeInset: () => this.widgetEdgeInset,
      setWidgetDisplayId: (displayId) => {
        this.widgetDisplayId = displayId;
      },
      preloadPath: path.join(__dirname, "preload.js"),
      notesWidgetFilePath: path.join(
        __dirname,
        `../renderer/${NOTES_WIDGET_WINDOW_VITE_NAME}/notes-widget.html`,
      ),
      mainWindowViteDevServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL || undefined,
    });

    logger.main.info("WindowManager created with dependencies");
  }

  private async getThemeColors(): Promise<{
    backgroundColor: string;
    symbolColor: string;
  }> {
    const uiSettings = await this.settingsService.getUISettings();
    const theme = uiSettings.theme;

    // Determine if we should use dark colors
    let isDark = false;
    if (theme === "dark") {
      isDark = true;
    } else if (theme === "light") {
      isDark = false;
    } else if (theme === "system") {
      isDark = nativeTheme.shouldUseDarkColors;
    }

    // Return appropriate colors
    return isDark
      ? { backgroundColor: "#181818", symbolColor: "#fafafa" }
      : { backgroundColor: "#ffffff", symbolColor: "#0a0a0a" };
  }

  private async syncNativeThemeSource(): Promise<void> {
    const uiSettings = await this.settingsService.getUISettings();
    const desiredThemeSource = uiSettings.theme;

    if (nativeTheme.themeSource === desiredThemeSource) {
      return;
    }

    nativeTheme.themeSource = desiredThemeSource;
    logger.main.info("Synced native theme source", {
      themeSource: desiredThemeSource,
    });
  }

  async updateAllWindowThemes(): Promise<void> {
    await this.syncNativeThemeSource();
    const colors = await this.getThemeColors();

    // Update main window (macOS uses vibrancy, no title bar overlay)
    if (
      process.platform !== "darwin" &&
      this.mainWindow &&
      !this.mainWindow.isDestroyed()
    ) {
      this.mainWindow.setTitleBarOverlay({
        color: colors.backgroundColor,
        symbolColor: colors.symbolColor,
        height: 32,
      });
    }

    // Update onboarding window if it exists
    // Note: onboarding window has frame: false, so no title bar to update

    logger.main.info("Updated window themes", colors);
  }

  private setupThemeListener(): void {
    if (this.themeListenerSetup) return;

    // Listen for system theme changes
    nativeTheme.on("updated", async () => {
      const uiSettings = await this.settingsService.getUISettings();
      const theme = uiSettings.theme;

      // Only update if theme is set to "system"
      if (theme === "system") {
        await this.updateAllWindowThemes();
        logger.main.info("System theme changed, updating windows");
      }
    });

    this.themeListenerSetup = true;
    logger.main.info("Theme listener setup complete");
  }

  /**
   * Creates a new main window or shows existing one.
   * @param initialRoute - Optional route to navigate to when creating a NEW window.
   *                       This is passed as a URL hash to avoid race conditions where
   *                       the renderer isn't ready to receive IPC navigation events.
   *                       If window already exists, caller should use webContents.send()
   *                       to navigate (renderer is already loaded and listening).
   * @param options.inactive - Show a NEW window without activating the app
   *                           (no focus change, no macOS Space switch).
   */
  async createOrShowMainWindow(
    initialRoute?: string,
    { inactive = false }: { inactive?: boolean } = {},
  ): Promise<void> {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      if (this.mainWindow.isMinimized()) {
        this.mainWindow.restore();
      }
      this.mainWindow.show();
      this.mainWindow.focus();
      return;
    }

    // Setup theme listener on first window creation
    this.setupThemeListener();

    await this.syncNativeThemeSource();

    // Get theme colors before creating window
    const colors = await this.getThemeColors();

    const primaryDisplay = screen.getPrimaryDisplay();
    const windowHeight = Math.min(800, primaryDisplay.workAreaSize.height - 40);

    this.mainWindow = new BrowserWindow({
      width: 1200,
      height: windowHeight,
      show: !inactive,
      frame: true,
      backgroundColor:
        process.platform === "darwin" ? "#00000000" : colors.backgroundColor,
      ...(process.platform === "darwin"
        ? {
            titleBarStyle: "hiddenInset",
            vibrancy: "menu",
          }
        : {
            titleBarStyle: "hidden",
            titleBarOverlay: {
              color: colors.backgroundColor,
              symbolColor: colors.symbolColor,
              height: 32,
            },
          }),
      trafficLightPosition: this.getTrafficLightPosition(),
      useContentSize: true,
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        nodeIntegration: false,
        contextIsolation: true,
      },
    });
    if (inactive) {
      this.mainWindow.showInactive();
    }

    openExternalLinksInBrowser(
      this.mainWindow,
      MAIN_WINDOW_VITE_DEV_SERVER_URL,
    );

    // Load the window URL, appending initial route as hash if provided
    // This avoids race conditions when the renderer isn't ready for IPC events
    if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
      const url = initialRoute
        ? `${MAIN_WINDOW_VITE_DEV_SERVER_URL}#${initialRoute}`
        : MAIN_WINDOW_VITE_DEV_SERVER_URL;
      this.mainWindow.loadURL(url);
    } else {
      this.mainWindow.loadFile(
        path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
        initialRoute ? { hash: initialRoute } : undefined,
      );
    }

    this.mainWindow.on("close", () => {
      // "close" fires before destruction — the window is still live here.
      this.emit("window-closing", this.mainWindow!);
    });

    this.mainWindow.on("closed", () => {
      // Window is already destroyed, just clean up reference
      this.mainWindow = null;
    });

    this.emit("window-created", this.mainWindow!);
  }

  /**
   * Make sure the widget window exists. The renderer applies normal visibility
   * once it has loaded the preference and current widget content state.
   */
  async ensureWidgetWindow(): Promise<void> {
    if (!this.widgetWindow || this.widgetWindow.isDestroyed()) {
      await this.createWidgetWindow();
    } else {
      this.reassertWidgetZOrder();
    }
  }

  async createWidgetWindow(): Promise<void> {
    const mainScreen = screen.getPrimaryDisplay();
    const widgetBounds = this.getWidgetDefaultBounds(mainScreen.workArea);

    logger.main.info("Creating widget window", {
      display: mainScreen.id,
      workArea: mainScreen.workArea,
      widgetBounds,
      edgeInset: this.widgetEdgeInset,
    });

    this.widgetWindow = new BrowserWindow({
      show: false,
      ...widgetBounds,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      resizable: false,
      maximizable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      // prevent main window from gaining focus upon clicks on widget
      ...(process.platform === "darwin" && { type: "panel" }),
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        nodeIntegration: false,
        contextIsolation: true,
      },
    });

    this.widgetDisplayId = mainScreen.id;

    // Set pass-through mode in normal widget state
    this.setWidgetIgnoreMouseEvents(true);

    logger.main.info("Widget window created", {
      bounds: this.widgetWindow.getBounds(),
      isVisible: this.widgetWindow.isVisible(),
    });

    if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
      const devUrl = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
      devUrl.pathname = "widget.html";
      logger.main.info("Loading widget from dev server", devUrl.toString());
      this.widgetWindow.loadURL(devUrl.toString());
    } else {
      const widgetPath = path.join(
        __dirname,
        `../renderer/${WIDGET_WINDOW_VITE_NAME}/widget.html`,
      );
      logger.main.info("Loading widget from file", widgetPath);
      this.widgetWindow.loadFile(widgetPath);
    }

    this.widgetWindow.on("close", () => {
      // "close" fires before destruction — the window is still live here.
      this.emit("window-closing", this.widgetWindow!);
    });

    this.widgetWindow.on("closed", () => {
      // Window is already destroyed, just clean up reference
      this.widgetWindow = null;
    });

    this.widgetWindow.on("moved", () => {
      if (!this.widgetWindow || this.widgetWindow.isDestroyed()) {
        return;
      }
      const display = screen.getDisplayMatching(this.widgetWindow.getBounds());
      this.widgetDisplayId = display.id;
    });

    if (process.platform === "darwin") {
      // Third-party macOS taskbars can sit above Electron's "floating" level.
      // Use a higher panel level so the widget stays visible above them.
      this.widgetWindow.setAlwaysOnTop(true, "screen-saver", 1);
      this.widgetWindow.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        // Skip Electron's default UIElement<->Foreground process-type
        // transform, which otherwise briefly hides the window and Dock icon
        // on every call.
        skipTransformProcessType: true,
      });
      this.widgetWindow.setHiddenInMissionControl(true);
    } else if (process.platform === "win32") {
      // On Windows, "screen-saver" keeps the topmost window above the taskbar.
      // It still shares one topmost band with other overlays, so content edges
      // explicitly reassert its ordering. The widget window is inset from screen
      // edges to allow taskbar auto-hide detection.
      // See: https://github.com/electron/electron/issues/11830
      this.widgetWindow.setAlwaysOnTop(true, "screen-saver");
    }

    // Set up display change notifications for all platforms
    this.setupDisplayChangeNotifications();

    this.emit("window-created", this.widgetWindow!);

    logger.main.info(
      "Widget window created (visibility controlled by widget renderer)",
    );
  }

  // TODO(maybe): fold onboarding into the main window as a TanStack Router
  // route instead of a dedicated window. Open questions before doing so:
  // chrome differences (fixed 1160 non-resizable vs resizable main), close
  // semantics (onboarding close = quit vs main close = hide to tray), and the
  // production relaunch on completion, which a shared window doesn't remove.
  async createOrShowOnboardingWindow({
    inactive = false,
  }: { inactive?: boolean } = {}): Promise<void> {
    if (this.onboardingWindow && !this.onboardingWindow.isDestroyed()) {
      this.onboardingWindow.show();
      this.onboardingWindow.focus();
      return;
    }

    // Setup theme listener if not already done
    this.setupThemeListener();

    await this.syncNativeThemeSource();

    // Get theme colors before creating window (onboarding follows the app
    // theme like every other window).
    const colors = await this.getThemeColors();

    const primaryDisplay = screen.getPrimaryDisplay();
    const windowHeight = Math.min(928, primaryDisplay.workAreaSize.height - 40);

    this.onboardingWindow = new BrowserWindow({
      width: 1160,
      height: windowHeight,
      show: !inactive,
      backgroundColor: colors.backgroundColor,
      frame: true,
      titleBarStyle: "hidden",
      titleBarOverlay: {
        color: colors.backgroundColor,
        symbolColor: colors.symbolColor,
        height: 32,
      },
      trafficLightPosition: this.getTrafficLightPosition(),
      resizable: false,
      center: true,
      modal: true,
      webPreferences: {
        preload: path.join(__dirname, "onboarding-preload.js"),
        nodeIntegration: false,
        contextIsolation: true,
      },
    });
    if (inactive) {
      this.onboardingWindow.showInactive();
    }

    if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
      const devUrl = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
      devUrl.pathname = "onboarding.html";
      this.onboardingWindow.loadURL(devUrl.toString());
    } else {
      this.onboardingWindow.loadFile(
        path.join(
          __dirname,
          `../renderer/${ONBOARDING_WINDOW_VITE_NAME}/onboarding.html`,
        ),
      );
    }

    this.onboardingWindow.on("close", () => {
      this.emit("window-closing", this.onboardingWindow!);
    });

    this.onboardingWindow.on("closed", () => {
      this.onboardingWindow = null;
    });

    // Disable main window while onboarding is open
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.setEnabled(false);
    }

    this.emit("window-created", this.onboardingWindow!);
    logger.main.info("Onboarding window created");
  }

  closeOnboardingWindow(): void {
    if (this.onboardingWindow && !this.onboardingWindow.isDestroyed()) {
      this.onboardingWindow.close();
    }

    // Re-enable main window
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.setEnabled(true);
      this.mainWindow.show();
      this.mainWindow.focus();
    }
  }

  showWidget(): void {
    if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
      this.widgetWindow.showInactive();
      this.reassertWidgetZOrder();
    }
  }

  hideWidget(): void {
    if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
      this.widgetWindow.hide();
    }
  }

  isWidgetTemporarilyHidden(): boolean {
    return this.widgetHiddenUntil !== null;
  }

  /**
   * Hide the resting widget for one hour. The widget renderer treats this as
   * "show widget while inactive" off, so the widget still shows for a
   * recording, a toast or a draft review. Not saved: a restart shows it.
   */
  hideWidgetTemporarily(): void {
    this.widgetHiddenUntil = Date.now() + WIDGET_TEMPORARY_HIDE_MS;
    if (!this.widgetHideCheckInterval) {
      this.widgetHideCheckInterval = setInterval(() => {
        if (
          this.widgetHiddenUntil !== null &&
          Date.now() >= this.widgetHiddenUntil
        ) {
          this.showWidgetAgain();
        }
      }, WIDGET_HIDE_CHECK_INTERVAL_MS);
    }
    logger.main.info("Widget hidden for one hour");
    this.emit("widget-temporary-hide-changed", true);
  }

  showWidgetAgain(): void {
    this.stopWidgetHideCheck();
    if (this.widgetHiddenUntil === null) {
      return;
    }
    this.widgetHiddenUntil = null;
    logger.main.info("Widget shown again");
    this.emit("widget-temporary-hide-changed", false);
  }

  private stopWidgetHideCheck(): void {
    if (this.widgetHideCheckInterval) {
      clearInterval(this.widgetHideCheckInterval);
      this.widgetHideCheckInterval = null;
    }
  }

  /**
   * Restore a visible widget's always-on-top status and native ordering.
   */
  reassertWidgetZOrder(): void {
    if (
      process.platform === "win32" &&
      this.widgetWindow &&
      !this.widgetWindow.isDestroyed() &&
      this.widgetWindow.isVisible()
    ) {
      this.widgetWindow.setAlwaysOnTop(true, "screen-saver");
    }
  }

  private setupDisplayChangeNotifications(): void {
    // Set up comprehensive display event listeners
    screen.on("display-added", () => this.handleDisplayChange("display-added"));
    screen.on("display-removed", () =>
      this.handleDisplayChange("display-removed"),
    );
    screen.on("display-metrics-changed", () =>
      this.handleDisplayChange("display-metrics-changed"),
    );

    // Set up focus-based display detection
    this.setupFocusBasedDisplayDetection();

    // Set up cursor polling to detect when user moves to different display
    // we want to avoid polling mechanisms, we will get back to this if current soln doesn't work
    // this.startCursorPolling();

    // macOS-specific workspace change notifications
    if (process.platform === "darwin") {
      try {
        systemPreferences.subscribeWorkspaceNotification(
          "NSWorkspaceActiveDisplayDidChangeNotification",
          () => {
            this.handleDisplayChange("workspace-change");
          },
        );
      } catch (error) {
        logger.main.warn(
          "Failed to subscribe to workspace notifications:",
          error,
        );
      }
    }

    logger.main.info("Set up display change event listeners");
  }

  private setupFocusBasedDisplayDetection(): void {
    // Listen for any window focus events to detect active display changes
    app.on("browser-window-focus", (_event, window) => {
      if (!window || window.isDestroyed()) return;

      // Get the display where the focused window is located
      const focusedWindowDisplay = screen.getDisplayMatching(
        window.getBounds(),
      );

      if (focusedWindowDisplay.id === this.widgetDisplayId) {
        return;
      }

      // If the focused window is on a different display than our current one
      logger.main.info("Active display changed due to window focus", {
        previousDisplayId: this.widgetDisplayId,
        newDisplayId: focusedWindowDisplay.id,
      });

      this.widgetDisplayId = focusedWindowDisplay.id;

      // Update widget window bounds to new display
      if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
        this.widgetWindow.setBounds(
          this.getWidgetDefaultBounds(focusedWindowDisplay.workArea),
        );
      }
    });
  }

  private startCursorPolling(): void {
    // Poll cursor position every 500ms to detect display changes
    this.cursorPollingInterval = setInterval(() => {
      if (!this.widgetWindow || this.widgetWindow.isDestroyed()) return;

      const cursorPoint = screen.getCursorScreenPoint();
      const cursorDisplay = screen.getDisplayNearestPoint(cursorPoint);

      if (cursorDisplay.id === this.widgetDisplayId) {
        return;
      }

      // If cursor moved to a different display
      logger.main.info("Active display changed due to cursor movement", {
        previousDisplayId: this.widgetDisplayId,
        newDisplayId: cursorDisplay.id,
        cursorPoint,
      });

      this.widgetDisplayId = cursorDisplay.id;

      // Update widget window bounds to new display
      this.widgetWindow.setBounds(
        this.getWidgetDefaultBounds(cursorDisplay.workArea),
      );
    }, 500); // Poll every 500ms

    logger.main.info("Started cursor polling for display detection");
  }

  handleDisplayChange(event: string): void {
    logger.main.debug("handleDisplayChange", { event });

    if (!this.widgetWindow || this.widgetWindow.isDestroyed()) return;

    // Get the current display based on cursor position
    const cursorPoint = screen.getCursorScreenPoint();
    const currentDisplay = screen.getDisplayNearestPoint(cursorPoint);

    // Update window bounds to match new display's work area
    this.widgetWindow.setBounds(
      this.getWidgetDefaultBounds(currentDisplay.workArea),
    );
    this.widgetDisplayId = currentDisplay.id;
    logger.main.info("Display configuration changed", {
      displayId: currentDisplay.id,
      workArea: currentDisplay.workArea,
      event,
    });
  }

  setWidgetIgnoreMouseEvents(ignore: boolean): void {
    if (!this.widgetWindow || this.widgetWindow.isDestroyed()) {
      return;
    }
    // Linux does not forward mouse moves to a window that ignores the mouse,
    // so the pill could never see the pointer again. The widget is clipped to
    // the pill instead.
    if (process.platform === "linux") {
      this.widgetIgnoresMouse = ignore;
      this.applyLinuxWidgetShape();
      return;
    }

    this.widgetWindow.setIgnoreMouseEvents(ignore, { forward: true });
  }

  /** Linux only: the pill's rectangle in the widget window. */
  setWidgetHitAreas(areas: Electron.Rectangle[]): void {
    this.widgetHitAreas = areas;
    this.applyLinuxWidgetShape();
  }

  /**
   * Linux X11: while the widget ignores the mouse, shape the window to the
   * pill and any notification card, each with its shadow. Clicks outside the
   * shape reach the window below, and the pill and the card still get the
   * pointer, so their hover gives back the full window. The shape also clips
   * drawing, so any other visible content (toasts, draft review) comes with a
   * pass-through reason that removes the shape.
   */
  private applyLinuxWidgetShape(): void {
    const widget = this.widgetWindow;
    if (!widget || widget.isDestroyed() || !linuxWidgetUsesX11()) return;
    const areas = this.widgetIgnoresMouse ? this.widgetHitAreas : [];
    const margin = 16;
    // On X11 an empty list gives an empty shape (an invisible window), not
    // the full window, so the full window is one rectangle.
    const { width, height } = widget.getBounds();
    widget.setShape(
      areas.length > 0
        ? areas.map((area) => ({
            x: Math.max(0, area.x - margin),
            y: Math.max(0, area.y - margin),
            width: area.width + 2 * margin,
            height: area.height + 2 * margin,
          }))
        : [{ x: 0, y: 0, width, height }],
    );
  }

  isNotesWindowVisible(): boolean {
    return this.notesWindowController.isVisible();
  }

  closeNotesWindow(): void {
    const notesWindow = this.notesWindowController.getWindow();
    if (notesWindow && !notesWindow.isDestroyed()) {
      // Notes closing is a recovery edge for any third-party topmost window
      // raised during the session. This is a no-op when policy hid the widget.
      notesWindow.once("closed", () => this.reassertWidgetZOrder());
    }
    this.notesWindowController.close();
  }

  openNotesWindow(noteId?: string): void {
    this.notesWindowController.open(noteId);
  }

  async navigateMainWindow(route: string): Promise<void> {
    const existingWindow = this.getMainWindow();
    const windowExisted =
      existingWindow !== null && !existingWindow.isDestroyed();

    await this.createOrShowMainWindow(route);

    if (windowExisted) {
      const mainWindow = this.getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("navigate", route);
      }
    }
  }

  getMainWindow(): BrowserWindow | null {
    return this.mainWindow;
  }

  getWidgetWindow(): BrowserWindow | null {
    return this.widgetWindow;
  }

  getNotesWindow(): BrowserWindow | null {
    return this.notesWindowController.getWindow();
  }

  /**
   * Bring the onboarding wizard forward if it is open. Returns true when it
   * was, so a caller can skip opening the main window beside it.
   */
  focusOnboardingWindow(): boolean {
    const onboardingWindow = this.onboardingWindow;
    if (!onboardingWindow || onboardingWindow.isDestroyed()) {
      return false;
    }
    if (onboardingWindow.isMinimized()) {
      onboardingWindow.restore();
    }
    onboardingWindow.show();
    onboardingWindow.focus();
    return true;
  }

  /**
   * Open a main-window route, or bring the onboarding wizard forward while
   * it is open, so the main window never opens beside it.
   */
  showMainWindowRoute(route: string): void {
    if (this.focusOnboardingWindow()) {
      return;
    }
    void this.navigateMainWindow(route);
  }

  getOnboardingWindow(): BrowserWindow | null {
    return this.onboardingWindow;
  }

  isOnboardingOpen(): boolean {
    return Boolean(
      this.onboardingWindow && !this.onboardingWindow.isDestroyed(),
    );
  }

  getAllWindows(): (BrowserWindow | null)[] {
    return [
      this.mainWindow,
      this.widgetWindow,
      this.notesWindowController.getWindow(),
      this.onboardingWindow,
    ];
  }

  openAllDevTools(): void {
    const windows = this.getAllWindows().filter(
      (window): window is BrowserWindow =>
        window !== null && !window.isDestroyed(),
    );

    windows.forEach((window) => {
      if (window.webContents && !window.webContents.isDevToolsOpened()) {
        window.webContents.openDevTools();
      }
    });

    logger.main.info(`Opened dev tools for ${windows.length} windows`);
  }

  cleanup(): void {
    this.notesWindowController.cleanup();
    this.stopWidgetHideCheck();

    // Stop cursor polling
    if (this.cursorPollingInterval) {
      clearInterval(this.cursorPollingInterval);
      this.cursorPollingInterval = null;
      logger.main.info("Stopped cursor polling");
    }

    // Remove display event listeners
    screen.removeAllListeners("display-added");
    screen.removeAllListeners("display-removed");
    screen.removeAllListeners("display-metrics-changed");

    // Remove focus event listener
    app.removeAllListeners("browser-window-focus");

    logger.main.info("Cleaned up display and focus event listeners");
  }
}
