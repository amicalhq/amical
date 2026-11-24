import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import { EventEmitter } from "events";
import { Effect, Layer } from "effect";
import { SettingsServiceTag, EarlyRefsTag } from "../main/runtime/tags";
import { step, up } from "../main/runtime/layer-helpers";
import { setApplicationLocale } from "../i18n/application-locale";
import { logger as mainLogger } from "../main/logger";
import { FormatterConfig } from "../types/formatter";
import {
  getSettingsSection,
  updateSettingsSection,
  getAppSettings,
  updateAppSettings,
  getDefaultShortcuts,
} from "../db/app-settings";
import type { AppSettingsData } from "../db/schema";
import {
  normalizeOllamaUrl,
  normalizeOpenAICompatibleBaseURL,
} from "../utils/provider-utils";
import { DEFAULT_HISTORY_RETENTION_PERIOD } from "../constants/history-retention";
import { isLinux, isWindows, LINUX_APP_ID } from "../utils/platform";
import type { MicrophonePriorityEntry } from "../utils/audio-devices";
import { oneCodePerLanguage } from "../constants/languages";
import { logger } from "../main/logger";
import { SILENT_START_ARG } from "../main/launch-options";
import type {
  ShortcutBindings,
  ShortcutsConfig,
} from "../utils/shortcut-validation";

type DictationSettings = NonNullable<AppSettingsData["dictation"]>;

const MAX_REMEMBERED_LANGUAGES = 10;

/**
 * The languages the menus list: `used` plus the active ones, one code per
 * spoken language, oldest first. Over the cap, the oldest inactive codes go;
 * active codes always stay.
 */
function rememberLanguages(used: string[], active: string[]): string[] {
  const merged = oneCodePerLanguage([...used, ...active]);
  let excess = merged.length - MAX_REMEMBERED_LANGUAGES;
  return merged.filter((code) => {
    if (excess > 0 && !active.includes(code)) {
      excess--;
      return false;
    }
    return true;
  });
}

function assignedShortcutBindings(
  bindings: ShortcutBindings,
): ShortcutBindings {
  return bindings.filter((binding) => binding.length > 0);
}

function getSquirrelUpdateExePath(): string {
  return path.resolve(path.dirname(process.execPath), "..", "Update.exe");
}

function runSquirrelShortcutCommand(
  updateExe: string,
  args: string[],
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(updateExe, args, {
      detached: false,
      stdio: "ignore",
      windowsHide: true,
    });

    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`Squirrel shortcut command exited with code ${code}`));
    });
  });
}

/**
 * Electron has no login items on Linux. Write or remove an XDG autostart
 * entry instead. It starts the packaged launcher, so the app gets the same
 * flags as from the app menu.
 */
function syncLinuxAutostart(openAtLogin: boolean): void {
  // On Linux appData is $XDG_CONFIG_HOME, or ~/.config.
  const entryPath = path.join(
    app.getPath("appData"),
    "autostart",
    `${LINUX_APP_ID}.desktop`,
  );
  if (!openAtLogin) {
    rmSync(entryPath, { force: true });
    return;
  }
  const launcher = path.join(process.resourcesPath, "amical-launcher");
  mkdirSync(path.dirname(entryPath), { recursive: true });
  writeFileSync(
    entryPath,
    [
      "[Desktop Entry]",
      "Type=Application",
      `Name=${app.getName()}`,
      `Exec="${launcher}" ${SILENT_START_ARG}`,
      `Icon=${LINUX_APP_ID}`,
      "X-GNOME-Autostart-enabled=true",
      "",
    ].join("\n"),
  );
}

function syncWindowsSquirrelAutoLaunch(openAtLogin: boolean): void {
  const updateExe = getSquirrelUpdateExePath();

  if (!existsSync(updateExe)) {
    logger.main.warn(
      "Squirrel Update.exe not found; falling back to Electron login item settings",
      { updateExe },
    );
    app.setLoginItemSettings({ openAtLogin, args: [SILENT_START_ARG] });
    return;
  }

  // Squirrel shortcuts should point at Update.exe, not the versioned app-*/exe.
  // Clear Electron's direct login item first so Windows does not keep launching
  // an old app directory after a staged update.
  app.setLoginItemSettings({ openAtLogin: false });

  const target = path.basename(process.execPath);
  const args = [
    `${openAtLogin ? "--createShortcut" : "--removeShortcut"}=${target}`,
    "--shortcut-locations=Startup",
  ];
  if (openAtLogin) {
    args.push(`--process-start-args=${SILENT_START_ARG}`);
  }

  void runSquirrelShortcutCommand(updateExe, args)
    .then(() => {
      logger.main.info("Windows Squirrel startup shortcut synced", {
        openAtLogin,
      });
    })
    .catch((error) => {
      logger.main.error("Failed to sync Windows Squirrel startup shortcut", {
        error,
        openAtLogin,
        updateExe,
      });
    });
}

/**
 * Database-backed settings service with typed configuration
 */
export interface AppPreferences {
  launchAtLogin: boolean;
  minimizeToTray: boolean;
  showWidgetWhileInactive: boolean;
  showInDock: boolean;
  muteSystemAudio: boolean;
  muteDictationSounds: boolean;
  autoDictateOnNewNote: boolean;
  preserveClipboard: boolean;
  allowInjectedKeys: boolean;
}

export interface HistorySettings {
  retentionPeriod: NonNullable<AppSettingsData["history"]>["retentionPeriod"];
}

export interface LabsSettings {
  selfCorrection: boolean;
}

export class SettingsService extends EventEmitter {
  // Construction goes through Live: the graph is the only thing that may
  // build this service, which also makes single-construction structural.
  private constructor() {
    super();
  }

  /**
   * The service's layer. Registers the early ref (the facade's nullable
   * accessor serves the crash path mid-build) and owns the composition-root
   * side effect of applying the persisted locale. Composed into AppLive by
   * src/main/runtime/layers.ts.
   */
  static readonly Live: Layer.Layer<SettingsServiceTag, never, EarlyRefsTag> =
    Layer.effect(
      SettingsServiceTag,
      Effect.gen(function* () {
        const earlyRefs = yield* EarlyRefsTag;
        const service = new SettingsService();
        yield* Effect.sync(() => {
          earlyRefs.settingsService = service;
        });
        const uiSettings = yield* step(() => service.getUISettings());
        yield* Effect.sync(() => setApplicationLocale(uiSettings.locale));
        mainLogger.main.info("Settings service initialized");
        up("settingsService");
        return service;
      }),
    );

  /**
   * Test-only escape hatch: a raw instance for unit tests that drive the
   * settings API directly. Production construction goes through Live.
   */
  static createForTests(): SettingsService {
    return new SettingsService();
  }

  /**
   * Get formatter configuration
   */
  async getFormatterConfig(): Promise<FormatterConfig | null> {
    const formatterConfig = await getSettingsSection("formatterConfig");
    return formatterConfig || null;
  }

  /**
   * Set formatter configuration
   */
  async setFormatterConfig(config: FormatterConfig): Promise<void> {
    await updateSettingsSection("formatterConfig", config);
    this.emit("formatter-config-changed", config);
  }

  /**
   * Get all app settings
   */
  async getAllSettings(): Promise<AppSettingsData> {
    return await getAppSettings();
  }

  /**
   * Update multiple settings at once
   */
  async updateSettings(
    settings: Partial<AppSettingsData>,
  ): Promise<AppSettingsData> {
    return await updateAppSettings(settings);
  }

  /**
   * Get UI settings
   */
  async getUISettings(): Promise<NonNullable<AppSettingsData["ui"]>> {
    return (
      (await getSettingsSection("ui")) ?? {
        theme: "system",
      }
    );
  }

  /**
   * Update UI settings
   */
  async setUISettings(
    uiSettings: NonNullable<AppSettingsData["ui"]>,
  ): Promise<void> {
    await updateSettingsSection("ui", uiSettings);

    // AppManager handles window updates when the theme changes.
    this.emit("theme-changed", { theme: uiSettings.theme });
  }

  /**
   * Get transcription settings
   */
  async getTranscriptionSettings(): Promise<AppSettingsData["transcription"]> {
    return await getSettingsSection("transcription");
  }

  /**
   * Update transcription settings
   */
  async setTranscriptionSettings(
    transcriptionSettings: AppSettingsData["transcription"],
  ): Promise<void> {
    await updateSettingsSection("transcription", transcriptionSettings);
    this.emit("transcription-settings-changed", transcriptionSettings);
  }

  /**
   * Get recording settings
   */
  async getRecordingSettings(): Promise<AppSettingsData["recording"]> {
    return await getSettingsSection("recording");
  }

  /**
   * Update recording settings
   */
  async setRecordingSettings(
    recordingSettings: AppSettingsData["recording"],
  ): Promise<void> {
    await updateSettingsSection("recording", recordingSettings);

    // Notify other windows (e.g. the widget) so they refresh the microphone
    // and other recording preferences instead of using stale cached values.
    this.emit("recording-settings-changed", recordingSettings);
  }

  /**
   * Set the ordered microphone fallback chain (index 0 = highest priority).
   */
  async setMicrophonePriority(
    priority: MicrophonePriorityEntry[],
  ): Promise<void> {
    const currentSettings = await this.getRecordingSettings();
    await this.setRecordingSettings({
      // Defaults match the canonical recording settings (app-settings.ts);
      // only used to backfill required fields on a first-ever write.
      defaultFormat: "wav",
      sampleRate: 16000,
      autoStopSilence: true,
      silenceThreshold: 3,
      maxRecordingDuration: 60,
      ...currentSettings,
      microphonePriority: priority,
      // Any explicit chain write supersedes a pending legacy-heal value.
      // TEMPORARY (v13 heal): remove with `pendingMicrophoneName` — see
      // useHealPendingMicrophone.
      pendingMicrophoneName: undefined,
    });
  }

  /** How often the Bluetooth-mic tip has been shown on this device. */
  async getBluetoothMicNoticeCount(): Promise<number> {
    return (await getSettingsSection("notices"))?.bluetoothMicShownCount ?? 0;
  }

  async setBluetoothMicNoticeCount(count: number): Promise<void> {
    const notices = await getSettingsSection("notices");
    await updateSettingsSection("notices", {
      ...notices,
      bluetoothMicShownCount: count,
    });
  }

  /**
   * Get dictation settings
   */
  async getDictationSettings(): Promise<
    NonNullable<AppSettingsData["dictation"]>
  > {
    const dictationSettings = await getSettingsSection("dictation");
    if (!dictationSettings) {
      throw new Error("Dictation settings are missing");
    }
    return dictationSettings;
  }

  /**
   * Update dictation settings from Settings or onboarding. A language removed
   * here is also forgotten by the menus; languages switched off from a menu
   * are not shown in Settings, so they stay remembered.
   */
  async setDictationSettings(
    dictationSettings: Pick<
      DictationSettings,
      "autoDetectEnabled" | "languages"
    >,
  ): Promise<void> {
    const previous = await getSettingsSection("dictation");
    const removed = (previous?.languages ?? []).filter(
      (code) => !dictationSettings.languages.includes(code),
    );
    const used = (previous?.usedLanguages ?? previous?.languages ?? []).filter(
      (code) => !removed.includes(code),
    );
    await this.writeDictationSettings({
      ...dictationSettings,
      usedLanguages: rememberLanguages(used, dictationSettings.languages),
    });
  }

  /**
   * Switch one dictation language on or off from a menu. The language stays
   * listed in the menus. Switching off the last language turns auto-detect
   * on instead, so the list never becomes empty.
   */
  async toggleDictationLanguage(code: string): Promise<void> {
    const current = await this.getDictationSettings();
    let { autoDetectEnabled, languages } = current;
    if (languages.includes(code)) {
      if (languages.length === 1) {
        autoDetectEnabled = true;
      } else {
        languages = languages.filter((language) => language !== code);
      }
    } else {
      if (languages.length === 0) {
        autoDetectEnabled = false;
      }
      languages = oneCodePerLanguage([...languages, code]);
    }
    await this.writeDictationSettings({
      autoDetectEnabled,
      languages,
      usedLanguages: rememberLanguages(
        current.usedLanguages ?? current.languages,
        languages,
      ),
    });
  }

  /**
   * Turn auto-detect on or off from a menu. The language list is kept.
   */
  async setDictationAutoDetect(autoDetectEnabled: boolean): Promise<void> {
    const current = await this.getDictationSettings();
    await this.writeDictationSettings({ ...current, autoDetectEnabled });
  }

  private async writeDictationSettings(
    dictationSettings: DictationSettings,
  ): Promise<void> {
    await updateSettingsSection("dictation", dictationSettings);
    this.emit("dictation-settings-changed", dictationSettings);
  }

  /**
   * Get experimental labs settings
   */
  async getLabsSettings(): Promise<LabsSettings> {
    const labsSettings = await getSettingsSection("labs");
    return {
      selfCorrection: labsSettings?.selfCorrection ?? false,
    };
  }

  /**
   * Update experimental labs settings
   */
  async setLabsSettings(labsSettings: LabsSettings): Promise<void> {
    await updateSettingsSection("labs", labsSettings);
  }

  /**
   * Get shortcuts configuration
   * Defaults are handled by app-settings.ts during initialization/migration
   */
  async getShortcuts(): Promise<ShortcutsConfig> {
    const shortcuts = await getSettingsSection("shortcuts");
    return {
      pushToTalk: shortcuts?.pushToTalk ?? [],
      toggleRecording: shortcuts?.toggleRecording ?? [],
      pasteLastTranscript: shortcuts?.pasteLastTranscript ?? [],
      newNote: shortcuts?.newNote ?? [],
      draftMode: shortcuts?.draftMode ?? [],
    };
  }

  /**
   * Update shortcuts configuration
   */
  async setShortcuts(shortcuts: ShortcutsConfig): Promise<void> {
    const normalized = {
      pushToTalk: assignedShortcutBindings(shortcuts.pushToTalk),
      toggleRecording: assignedShortcutBindings(shortcuts.toggleRecording),
      pasteLastTranscript: assignedShortcutBindings(
        shortcuts.pasteLastTranscript,
      ),
      newNote: assignedShortcutBindings(shortcuts.newNote),
      draftMode: assignedShortcutBindings(shortcuts.draftMode),
    };

    // Store empty binding lists as undefined to clear optional shortcuts.
    const dataToStore = {
      pushToTalk: normalized.pushToTalk.length
        ? normalized.pushToTalk
        : undefined,
      toggleRecording: normalized.toggleRecording.length
        ? normalized.toggleRecording
        : undefined,
      pasteLastTranscript: normalized.pasteLastTranscript.length
        ? normalized.pasteLastTranscript
        : undefined,
      newNote: normalized.newNote.length ? normalized.newNote : undefined,
      draftMode: normalized.draftMode.length ? normalized.draftMode : undefined,
    };
    await updateSettingsSection("shortcuts", dataToStore);
    this.emit("shortcuts-changed", normalized);
  }

  /**
   * Replace every shortcut with the platform defaults and return them.
   */
  async resetShortcuts(): Promise<ShortcutsConfig> {
    const defaults = getDefaultShortcuts();
    await this.setShortcuts(defaults);
    return defaults;
  }

  async getSystemShortcutIds(): Promise<AppSettingsData["systemShortcutIds"]> {
    return await getSettingsSection("systemShortcutIds");
  }

  async setSystemShortcutIds(
    ids: AppSettingsData["systemShortcutIds"],
  ): Promise<void> {
    await updateSettingsSection("systemShortcutIds", ids);
  }

  /**
   * Get model providers configuration
   */
  async getModelProvidersConfig(): Promise<
    AppSettingsData["modelProvidersConfig"]
  > {
    return await getSettingsSection("modelProvidersConfig");
  }

  /**
   * Update model providers configuration
   */
  async setModelProvidersConfig(
    config: AppSettingsData["modelProvidersConfig"],
  ): Promise<void> {
    await updateSettingsSection("modelProvidersConfig", config);
  }

  /**
   * Get OpenRouter configuration
   */
  async getOpenRouterConfig(): Promise<{ apiKey: string } | undefined> {
    const config = await this.getModelProvidersConfig();
    return config?.openRouter;
  }

  /**
   * Update OpenRouter configuration
   */
  async setOpenRouterConfig(config: { apiKey: string }): Promise<void> {
    const currentConfig = await this.getModelProvidersConfig();
    await this.setModelProvidersConfig({
      ...currentConfig,
      openRouter: config,
    });
  }

  /**
   * Get Ollama configuration
   */
  async getOllamaConfig(): Promise<{ url: string } | undefined> {
    const config = await this.getModelProvidersConfig();
    return config?.ollama;
  }

  /**
   * Update Ollama configuration
   */
  async setOllamaConfig(config: { url: string }): Promise<void> {
    const currentConfig = await this.getModelProvidersConfig();
    const normalizedUrl = normalizeOllamaUrl(config.url);

    // If URL is empty, remove the ollama config entirely
    if (normalizedUrl === "") {
      const updatedConfig = { ...currentConfig };
      delete updatedConfig.ollama;
      await this.setModelProvidersConfig(updatedConfig);
    } else {
      await this.setModelProvidersConfig({
        ...currentConfig,
        ollama: { url: normalizedUrl },
      });
    }
  }

  /**
   * Get OpenAI-compatible configuration
   */
  async getOpenAICompatibleConfig(): Promise<
    { apiKey: string; baseURL: string } | undefined
  > {
    const config = await this.getModelProvidersConfig();
    return config?.openAICompatible;
  }

  /**
   * Update OpenAI-compatible configuration
   */
  async setOpenAICompatibleConfig(config: {
    apiKey: string;
    baseURL: string;
  }): Promise<void> {
    const currentConfig = await this.getModelProvidersConfig();
    await this.setModelProvidersConfig({
      ...currentConfig,
      openAICompatible: {
        apiKey: config.apiKey.trim(),
        baseURL: normalizeOpenAICompatibleBaseURL(config.baseURL),
      },
    });
  }

  /**
   * Get default speech model (Whisper)
   */
  async getDefaultSpeechModel(): Promise<string | undefined> {
    const config = await this.getModelProvidersConfig();
    return config?.defaultSpeechModel;
  }

  /**
   * Set default speech model (Whisper)
   */
  async setDefaultSpeechModel(modelId: string | undefined): Promise<void> {
    const currentConfig = await this.getModelProvidersConfig();
    await this.setModelProvidersConfig({
      ...currentConfig,
      defaultSpeechModel: modelId,
    });
  }

  /**
   * Get default embedding model
   */
  async getDefaultEmbeddingModel(): Promise<string | undefined> {
    const config = await this.getModelProvidersConfig();
    return config?.defaultEmbeddingModel;
  }

  /**
   * Set default embedding model
   */
  async setDefaultEmbeddingModel(modelId: string | undefined): Promise<void> {
    const currentConfig = await this.getModelProvidersConfig();
    await this.setModelProvidersConfig({
      ...currentConfig,
      defaultEmbeddingModel: modelId,
    });
  }

  /**
   * Get app preferences (launch at login, minimize to tray, etc.)
   */
  async getPreferences(): Promise<AppPreferences> {
    const preferences = await getSettingsSection("preferences");
    return {
      launchAtLogin: preferences?.launchAtLogin ?? true,
      minimizeToTray: preferences?.minimizeToTray ?? true,
      showWidgetWhileInactive: preferences?.showWidgetWhileInactive ?? true,
      showInDock: preferences?.showInDock ?? true,
      muteSystemAudio: preferences?.muteSystemAudio ?? true,
      muteDictationSounds: preferences?.muteDictationSounds ?? false,
      autoDictateOnNewNote: preferences?.autoDictateOnNewNote ?? false,
      preserveClipboard: preferences?.preserveClipboard ?? true,
      allowInjectedKeys: preferences?.allowInjectedKeys ?? false,
    };
  }

  /**
   * Set app preferences and handle side effects
   */
  async setPreferences(preferences: Partial<AppPreferences>): Promise<void> {
    const currentPreferences = await this.getPreferences();
    const newPreferences = { ...currentPreferences, ...preferences };

    // Save to database
    await updateSettingsSection("preferences", newPreferences);

    // Handle launch at login change
    if (
      preferences.launchAtLogin !== undefined &&
      preferences.launchAtLogin !== currentPreferences.launchAtLogin
    ) {
      this.syncAutoLaunch();
    }

    // Emit change metadata for main-process and renderer listeners.
    this.emit("preferences-changed", {
      changes: preferences,
      showInDockChanged: preferences.showInDock !== undefined,
      muteSystemAudioChanged: preferences.muteSystemAudio !== undefined,
    });
  }

  /**
   * Get history settings
   */
  async getHistorySettings(): Promise<HistorySettings> {
    const history = await getSettingsSection("history");
    return {
      retentionPeriod:
        history?.retentionPeriod ?? DEFAULT_HISTORY_RETENTION_PERIOD,
    };
  }

  /**
   * Update history settings
   */
  async setHistorySettings(historySettings: HistorySettings): Promise<void> {
    const previousSettings = await this.getHistorySettings();
    await updateSettingsSection("history", historySettings);

    this.emit("history-settings-changed", {
      previous: previousSettings,
      current: historySettings,
    });
  }

  /**
   * Sync the auto-launch setting with the OS
   * This ensures the OS setting matches our stored preference
   */
  syncAutoLaunch(): void {
    // Get the current preference asynchronously and apply it
    this.getPreferences()
      .then((preferences) => {
        if (isWindows() && app.isPackaged) {
          syncWindowsSquirrelAutoLaunch(preferences.launchAtLogin);
          return;
        }
        if (isLinux()) {
          // A dev run must not register itself to start at login.
          if (app.isPackaged) syncLinuxAutostart(preferences.launchAtLogin);
          return;
        }

        app.setLoginItemSettings({
          openAtLogin: preferences.launchAtLogin,
          ...(isWindows() ? { args: [SILENT_START_ARG] } : {}),
        });
      })
      .catch((error) => {
        logger.main.error("Failed to sync auto-launch setting", { error });
      });
  }

  /**
   * Sync the dock visibility setting with macOS
   * This ensures the dock visibility matches our stored preference
   */
  syncDockVisibility(): void {
    // Only applicable on macOS where app.dock exists
    if (!app.dock) {
      return;
    }

    // Get the current preference asynchronously and apply it
    this.getPreferences().then((preferences) => {
      if (preferences.showInDock) {
        app.dock?.show();
      } else {
        app.dock?.hide();
      }
    });
  }

  /**
   * Get update channel
   */
  async getUpdateChannel(): Promise<"stable" | "beta"> {
    const settings = await getAppSettings();
    return settings.updateChannel ?? "stable";
  }

  /**
   * Set update channel
   */
  async setUpdateChannel(channel: "stable" | "beta"): Promise<void> {
    await updateAppSettings({ updateChannel: channel });
    this.emit("update-channel-changed", channel);
  }

  /**
   * Get telemetry settings. `enabled` is undefined until the user opts in,
   * opts out, or signs in; undefined counts as off.
   */
  async getTelemetrySettings(): Promise<
    NonNullable<AppSettingsData["telemetry"]>
  > {
    const telemetry = await getSettingsSection("telemetry");
    return telemetry ?? {};
  }

  /**
   * Update telemetry settings
   */
  async setTelemetrySettings(
    telemetrySettings: AppSettingsData["telemetry"],
  ): Promise<void> {
    await updateSettingsSection("telemetry", telemetrySettings);
  }

  /**
   * Get feature flags cache
   */
  async getFeatureFlags(): Promise<AppSettingsData["featureFlags"]> {
    return await getSettingsSection("featureFlags");
  }

  /**
   * Update feature flags cache
   */
  async setFeatureFlags(
    featureFlags: AppSettingsData["featureFlags"],
  ): Promise<void> {
    await updateSettingsSection("featureFlags", featureFlags);
  }

  /**
   * Get the persisted remote-config cache
   */
  async getRemoteConfig(): Promise<AppSettingsData["remoteConfig"]> {
    return await getSettingsSection("remoteConfig");
  }

  /**
   * Update the persisted remote-config cache
   */
  async setRemoteConfig(
    remoteConfig: AppSettingsData["remoteConfig"],
  ): Promise<void> {
    await updateSettingsSection("remoteConfig", remoteConfig);
  }
}
