import {
  app,
  Tray,
  Menu,
  nativeImage,
  clipboard,
  type MenuItemConstructorOptions,
} from "electron";
import * as path from "path";
import type { EventEmitter } from "events";
import { logger } from "../logger";
import type { WindowManager } from "../core/window-manager";
import type { SettingsService } from "../../services/settings-service";
import type { AutoUpdaterService } from "../services/auto-updater";
import type { DesktopRecordingLifecycle } from "../lifecycle/live";
import { getLatestTranscription } from "../../db/transcriptions";
import { formatShortcut } from "../../utils/keycode-map";
import { isMacOS, isWindows } from "../../utils/platform";
import { initMainI18n } from "../../i18n/main";
import {
  buildHideWidgetItem,
  buildLanguagesMenu,
  buildMicrophoneMenu,
  type Translate,
} from "../menus/quick-menu";
import { audioInputRegistry } from "../../services/audio-input-registry";

export interface TrayDependencies {
  settingsService: SettingsService;
  recordingLifecycle: DesktopRecordingLifecycle;
  autoUpdaterService: AutoUpdaterService;
  // The app menu's "Check for Updates" action.
  checkForUpdates: () => void;
}

export class TrayManager {
  private static instance: TrayManager | null = null;
  private tray: Tray | null = null;
  private windowManager: WindowManager | null = null;
  private deps: TrayDependencies | null = null;
  private t: Translate | null = null;
  private recordingIdle = true;
  private rebuildInFlight = false;
  private rebuildQueued = false;
  private unsubscribers: Array<() => void> = [];

  private constructor() {}

  static getInstance(): TrayManager {
    if (!TrayManager.instance) {
      TrayManager.instance = new TrayManager();
    }
    return TrayManager.instance;
  }

  async initialize(
    windowManager: WindowManager,
    locale: string | null | undefined,
    deps: TrayDependencies,
  ): Promise<void> {
    this.windowManager = windowManager;
    this.deps = deps;
    const i18n = await initMainI18n(locale);
    this.t = i18n.t.bind(i18n);

    // Create tray icon
    const iconPath = this.getIconPath();
    logger.main.info(`Loading tray icon from: ${iconPath}`);

    const icon = nativeImage.createFromPath(iconPath);

    // Log icon details for debugging
    const size = icon.getSize();
    logger.main.info(
      `Icon loaded - Width: ${size.width}, Height: ${size.height}, Empty: ${icon.isEmpty()}`,
    );

    // On macOS, mark as template image for proper light/dark mode support
    // Use guid to persist menu bar position between app launches
    if (isMacOS()) {
      icon.setTemplateImage(true);
    }
    this.tray = new Tray(icon);

    // Set tooltip
    this.tray.setToolTip(this.t("tray.tooltip"));

    if (isWindows()) {
      this.tray.on("click", this.openWindow);
      this.tray.on("double-click", this.openWindow);
    }

    // Rebuild the menu when anything it shows can change: the dictation
    // shortcut, the microphones, the languages, the last transcript, the
    // widget visibility and the update state.
    const rebuild = () => this.requestMenuRebuild();
    const listen = (emitter: EventEmitter, event: string) => {
      emitter.on(event, rebuild);
      this.unsubscribers.push(() => emitter.off(event, rebuild));
    };
    listen(deps.settingsService, "shortcuts-changed");
    listen(deps.settingsService, "preferences-changed");
    listen(deps.settingsService, "recording-settings-changed");
    listen(deps.settingsService, "dictation-settings-changed");
    listen(audioInputRegistry, "changed");
    listen(windowManager, "widget-temporary-hide-changed");
    listen(deps.autoUpdaterService, "state-changed");
    this.recordingIdle =
      deps.recordingLifecycle.getSnapshot().projection.publicState === "idle";
    const unsubscribeRecording = deps.recordingLifecycle.onSnapshot(
      (snapshot) => {
        const idle = snapshot.projection.publicState === "idle";
        if (idle === this.recordingIdle) return;
        this.recordingIdle = idle;
        this.requestMenuRebuild();
      },
    );
    this.unsubscribers.push(unsubscribeRecording);

    this.requestMenuRebuild();

    logger.main.info("Tray initialized successfully");
  }

  // During onboarding, focus the wizard instead of opening the main window
  // beside it (same guard as activate / second-instance). Returns true when
  // the wizard took the request.
  private focusOnboardingWindow(): boolean {
    const onboardingWindow = this.windowManager?.getOnboardingWindow();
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

  // Click and double-click can arrive before async window creation finishes.
  private openingWindow = false;
  private openWindow = async () => {
    if (!this.windowManager || this.openingWindow) {
      return;
    }
    this.openingWindow = true;
    try {
      logger.main.info("Open console requested from tray");
      if (this.focusOnboardingWindow()) {
        return;
      }
      await this.windowManager.createOrShowMainWindow();
    } catch (error) {
      logger.main.error("Failed to open window from tray", error);
    } finally {
      this.openingWindow = false;
    }
  };

  private openSettingsPage(route: string) {
    if (!this.windowManager || this.focusOnboardingWindow()) {
      return;
    }
    void this.windowManager.navigateMainWindow(route);
  }

  private copyLastTranscript = async () => {
    try {
      const latest = await getLatestTranscription();
      if (!latest?.text?.trim()) {
        return;
      }
      clipboard.writeText(latest.text);
      logger.main.info("Copied last transcript from tray");
    } catch (error) {
      logger.main.error("Failed to copy last transcript from tray", error);
    }
  };

  // Coalesce rebuilds: one runs at a time, and requests that arrive meanwhile
  // collapse into one more run with fresh data.
  private requestMenuRebuild(): void {
    if (this.rebuildInFlight) {
      this.rebuildQueued = true;
      return;
    }
    this.rebuildInFlight = true;
    void this.rebuildMenu()
      .catch((error) => {
        logger.main.error("Failed to rebuild tray menu", error);
      })
      .finally(() => {
        this.rebuildInFlight = false;
        if (this.rebuildQueued) {
          this.rebuildQueued = false;
          this.requestMenuRebuild();
        }
      });
  }

  private async rebuildMenu(): Promise<void> {
    const { tray, t, deps, windowManager } = this;
    if (!tray || !t || !deps || !windowManager) {
      return;
    }

    const [shortcuts, preferences, recording, dictation, latest] =
      await Promise.all([
        deps.settingsService.getShortcuts(),
        deps.settingsService.getPreferences(),
        deps.settingsService.getRecordingSettings(),
        deps.settingsService.getDictationSettings(),
        getLatestTranscription().catch((error) => {
          logger.main.warn("Failed to read last transcript for tray", error);
          return null;
        }),
      ]);

    const pushToTalk = shortcuts.pushToTalk[0];
    const dictateHint = pushToTalk?.length
      ? t("widget.hint.dictate", { keys: formatShortcut(pushToTalk) })
      : null;

    // Never destroy and recreate the Tray to refresh it (see cleanup()).
    tray.setToolTip(
      dictateHint ? `${t("tray.tooltip")} · ${dictateHint}` : t("tray.tooltip"),
    );

    const template: MenuItemConstructorOptions[] = [
      ...(dictateHint
        ? [
            { label: dictateHint, enabled: false },
            { type: "separator" as const },
          ]
        : []),
      {
        label: t("tray.openConsole"),
        click: this.openWindow,
      },
      {
        label: t("menu.settings"),
        click: () => this.openSettingsPage("/settings/preferences"),
      },
      { type: "separator" as const },
      buildMicrophoneMenu({
        t,
        audioInputs: audioInputRegistry.get(),
        priority: recording?.microphonePriority,
        idle: this.recordingIdle,
        setPriority: (priority) =>
          void deps.settingsService
            .setMicrophonePriority(priority)
            .catch((error) =>
              logger.main.error("Failed to set microphone from tray", error),
            ),
        openMicrophoneSettings: () =>
          this.openSettingsPage("/settings/dictation"),
      }),
      buildLanguagesMenu({
        t,
        dictation,
        idle: this.recordingIdle,
        toggleLanguage: (code) =>
          void deps.settingsService
            .toggleDictationLanguage(code)
            .catch((error) =>
              logger.main.error("Failed to toggle language from tray", error),
            ),
        setAutoDetect: (enabled) =>
          void deps.settingsService
            .setDictationAutoDetect(enabled)
            .catch((error) =>
              logger.main.error("Failed to set auto-detect from tray", error),
            ),
        openLanguageSettings: () =>
          this.openSettingsPage("/settings/dictation"),
      }),
      { type: "separator" as const },
      {
        label: t("tray.copyLastTranscript"),
        enabled: Boolean(latest?.text?.trim()),
        click: () => void this.copyLastTranscript(),
      },
      ...this.optional(
        buildHideWidgetItem(
          t,
          windowManager,
          preferences.showWidgetWhileInactive,
        ),
      ),
      { type: "separator" as const },
      this.buildUpdateItem(t, deps),
      ...(isMacOS()
        ? [{ role: "about" as const }]
        : [
            {
              label: t("tray.about"),
              click: () => {
                app.showAboutPanel();
              },
            },
          ]),
      {
        label: t("menu.version", { version: app.getVersion() }),
        enabled: false,
      },
      { type: "separator" as const },
      {
        label: t("tray.quit"),
        click: () => {
          logger.main.info("Quit requested from tray");
          app.quit();
        },
      },
    ];

    tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  private optional(
    item: MenuItemConstructorOptions | null,
  ): MenuItemConstructorOptions[] {
    return item ? [item] : [];
  }

  private buildUpdateItem(
    t: Translate,
    deps: TrayDependencies,
  ): MenuItemConstructorOptions {
    switch (deps.autoUpdaterService.getUpdateState()) {
      case "checking":
        return { label: t("settings.about.update.checking"), enabled: false };
      case "available":
        return {
          label: t("settings.about.update.downloading"),
          enabled: false,
        };
      case "downloaded":
        // Restarting mid-dictation would lose the recording.
        return {
          label: t("settings.about.update.restartButton"),
          enabled: this.recordingIdle,
          click: () => deps.autoUpdaterService.quitAndInstall(),
        };
      default:
        return {
          label: t("menu.checkForUpdates"),
          click: () => deps.checkForUpdates(),
        };
    }
  }

  private getIconPath(): string {
    // Use appropriate icon based on platform
    const iconName = isWindows()
      ? "tray.ico" // Windows uses a dedicated symbol at each display scale
      : "iconTemplate.png"; // macOS uses template naming convention

    if (app.isPackaged) {
      // When packaged, assets are placed next to the bundled resources path
      return path.join(process.resourcesPath, "assets", iconName);
    }

    // In development, rely on the project root returned by Electron
    // This avoids brittle relative traversals from the transpiled directory structure
    return path.join(app.getAppPath(), "assets", iconName);
  }

  cleanup(): void {
    for (const unsubscribe of this.unsubscribers) {
      unsubscribe();
    }
    this.unsubscribers = [];
    //! DO NOT MANUALLY DESTROY, THIS RESETS THE TRAY POSITION
    //! EVEN IF IT SHOULDN'T
    /* if (this.tray && !this.tray.isDestroyed()) {
      this.tray.destroy();
      this.tray = null;
      logger.main.info("Tray cleaned up");
    } */
  }
}
