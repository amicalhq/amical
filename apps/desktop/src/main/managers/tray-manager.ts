import {
  app,
  Tray,
  Menu,
  nativeImage,
  type MenuItemConstructorOptions,
} from "electron";
import * as path from "path";
import { logger } from "../logger";
import type { WindowManager } from "../core/window-manager";
import type { SettingsService } from "../../services/settings-service";
import type { AutoUpdaterService } from "../services/auto-updater";
import type { DesktopRecordingLifecycle } from "../lifecycle/live";
import { formatShortcut } from "../../utils/keycode-map";
import {
  isLinux,
  isMacOS,
  isWindows,
  matchPlatform,
} from "../../utils/platform";
import { initMainI18n } from "../../i18n/main";
import { loadQuickMenuItems, type Translate } from "../menus/quick-menu";
import type { ShortcutsConfig } from "../../utils/shortcut-validation";

function dictateHint(t: Translate, shortcuts: ShortcutsConfig): string | null {
  const pushToTalk = shortcuts.pushToTalk[0];
  return pushToTalk?.length
    ? t("widget.hint.dictate", { keys: formatShortcut(pushToTalk) })
    : null;
}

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
  private menuOpening = false;
  private stopShortcutsListener: (() => void) | null = null;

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

    // The menu is built each time it opens (no context menu is set), so it
    // always shows the current settings, last transcript and update state.
    if (isWindows()) {
      this.tray.on("click", this.openWindow);
      this.tray.on("double-click", this.openWindow);
      this.tray.on("right-click", this.openMenu);
    } else if (isLinux()) {
      // Linux has no dock icon; the tray is the way back to the console.
      this.tray.on("click", this.openWindow);
      // Electron cannot open a tray menu on demand on Linux. This menu is set
      // once, so it has only the items that never change.
      this.tray.setContextMenu(
        Menu.buildFromTemplate([
          ...this.buildOpenItems(this.t, windowManager),
          { type: "separator" },
          ...this.buildAppItems(this.t),
        ]),
      );
    } else {
      this.tray.on("click", this.openMenu);
      this.tray.on("right-click", this.openMenu);
    }

    // The tooltip names the dictation shortcut.
    const onShortcutsChanged = () => void this.updateToolTip();
    deps.settingsService.on("shortcuts-changed", onShortcutsChanged);
    this.stopShortcutsListener = () =>
      deps.settingsService.off("shortcuts-changed", onShortcutsChanged);
    await this.updateToolTip();

    logger.main.info("Tray initialized successfully");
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
      // During onboarding, focus the wizard instead of opening the main
      // window beside it (same guard as activate / second-instance).
      if (this.windowManager.focusOnboardingWindow()) {
        return;
      }
      await this.windowManager.createOrShowMainWindow();
    } catch (error) {
      logger.main.error("Failed to open window from tray", error);
    } finally {
      this.openingWindow = false;
    }
  };

  private async updateToolTip(): Promise<void> {
    const { tray, t, deps } = this;
    if (!tray || !t || !deps) {
      return;
    }
    try {
      const hint = dictateHint(t, await deps.settingsService.getShortcuts());
      tray.setToolTip(
        hint ? `${t("tray.tooltip")} · ${hint}` : t("tray.tooltip"),
      );
    } catch (error) {
      logger.main.warn("Failed to update tray tooltip", error);
    }
  }

  private openMenu = async () => {
    const { tray, t, deps, windowManager } = this;
    if (!tray || !t || !deps || !windowManager || this.menuOpening) {
      return;
    }
    this.menuOpening = true;
    try {
      const idle =
        deps.recordingLifecycle.getSnapshot().projection.publicState === "idle";
      const [shortcuts, quickItems] = await Promise.all([
        deps.settingsService.getShortcuts(),
        loadQuickMenuItems({
          t,
          settingsService: deps.settingsService,
          windowManager,
          idle,
        }),
      ]);
      const hint = dictateHint(t, shortcuts);

      const template: MenuItemConstructorOptions[] = [
        ...(hint
          ? [{ label: hint, enabled: false }, { type: "separator" as const }]
          : []),
        ...this.buildOpenItems(t, windowManager),
        { type: "separator" as const },
        quickItems.microphone,
        quickItems.languages,
        { type: "separator" as const },
        quickItems.copyLastTranscript,
        ...(quickItems.hideWidget ? [quickItems.hideWidget] : []),
        { type: "separator" as const },
        this.buildUpdateItem(t, deps, idle),
        ...this.buildAppItems(t),
      ];

      tray.popUpContextMenu(Menu.buildFromTemplate(template));
    } catch (error) {
      logger.main.error("Failed to open tray menu", error);
    } finally {
      this.menuOpening = false;
    }
  };

  private buildOpenItems(
    t: Translate,
    windowManager: WindowManager,
  ): MenuItemConstructorOptions[] {
    return [
      {
        label: t("tray.openConsole"),
        click: this.openWindow,
      },
      {
        label: t("menu.settings"),
        click: () => windowManager.showMainWindowRoute("/settings/preferences"),
      },
    ];
  }

  private buildAppItems(t: Translate): MenuItemConstructorOptions[] {
    return [
      isMacOS()
        ? { role: "about" }
        : {
            label: t("tray.about"),
            click: () => {
              app.showAboutPanel();
            },
          },
      {
        label: t("menu.version", { version: app.getVersion() }),
        enabled: false,
      },
      { type: "separator" },
      {
        label: t("tray.quit"),
        click: () => {
          logger.main.info("Quit requested from tray");
          app.quit();
        },
      },
    ];
  }

  private buildUpdateItem(
    t: Translate,
    deps: TrayDependencies,
    idle: boolean,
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
          enabled: idle,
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
    const iconName = matchPlatform({
      darwin: "iconTemplate.png", // macOS uses template naming convention
      win32: "tray.ico", // Windows uses a dedicated symbol at each display scale
      linux: "icon-256x256.png", // Linux panels show a colour icon as is
    });

    if (app.isPackaged) {
      // When packaged, assets are placed next to the bundled resources path
      return path.join(process.resourcesPath, "assets", iconName);
    }

    // In development, rely on the project root returned by Electron
    // This avoids brittle relative traversals from the transpiled directory structure
    return path.join(app.getAppPath(), "assets", iconName);
  }

  cleanup(): void {
    this.stopShortcutsListener?.();
    this.stopShortcutsListener = null;
    //! DO NOT MANUALLY DESTROY, THIS RESETS THE TRAY POSITION
    //! EVEN IF IT SHOULDN'T
    /* if (this.tray && !this.tray.isDestroyed()) {
      this.tray.destroy();
      this.tray = null;
      logger.main.info("Tray cleaned up");
    } */
  }
}
