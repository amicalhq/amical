import { clipboard, type MenuItemConstructorOptions } from "electron";
import { logger } from "../logger";
import type { WindowManager } from "../core/window-manager";
import type { initMainI18n } from "../../i18n/main";
import type { SettingsService } from "../../services/settings-service";
import {
  audioInputRegistry,
  type AudioInputsSnapshot,
} from "../../services/audio-input-registry";
import { getLatestTranscription } from "../../db/transcriptions";
import type { AppSettingsData } from "../../db/schema";
import {
  AVAILABLE_LANGUAGES,
  languageNameWithoutFlag,
} from "../../constants/languages";
import {
  DEFAULT_DEVICE_ID,
  mergeConnectedMicrophones,
  promoteAmongConnected,
  resolveActiveMicrophone,
  type AudioDevice,
  type MicrophonePriorityEntry,
} from "../../utils/audio-devices";

// Items shared by the tray menu and the widget's right-click menu.

export type Translate = Awaited<ReturnType<typeof initMainI18n>>["t"];

/**
 * "Hide Widget for 1 Hour", or "Show Widget" while hidden. Null when "Show
 * widget while inactive" is off, because the resting widget is hidden then.
 */
function buildHideWidgetItem(
  t: Translate,
  windowManager: WindowManager,
  showWidgetWhileInactive: boolean,
): MenuItemConstructorOptions | null {
  if (!showWidgetWhileInactive) {
    return null;
  }
  return windowManager.isWidgetTemporarilyHidden()
    ? {
        label: t("tray.showWidget"),
        click: () => windowManager.showWidgetAgain(),
      }
    : {
        label: t("tray.hideWidgetForHour"),
        click: () => windowManager.hideWidgetTemporarily(),
      };
}

// Windows menus read "&" as a mnemonic marker; double it so device names
// show as they are.
function deviceMenuLabel(label: string): string {
  return process.platform === "win32" ? label.replace(/&/g, "&&") : label;
}

/**
 * "Microphone ›": the system default and each connected input. The check
 * marks the mic the next dictation will use. A click promotes the mic in the
 * priority chain exactly as a click in Settings does, so a higher-ranked mic
 * that is unplugged still takes over when it comes back. Rows are disabled
 * while recording; a change applies to the next dictation. Until the widget
 * has reported the connected mics, only the settings row shows (a partial
 * list would check the wrong mic).
 */
export function buildMicrophoneMenu({
  t,
  audioInputs,
  priority,
  idle,
  setPriority,
  openMicrophoneSettings,
}: {
  t: Translate;
  audioInputs: AudioInputsSnapshot | null;
  priority: MicrophonePriorityEntry[] | undefined;
  idle: boolean;
  setPriority: (priority: MicrophonePriorityEntry[]) => void;
  openMicrophoneSettings: () => void;
}): MenuItemConstructorOptions {
  const settingsRow: MenuItemConstructorOptions = {
    label: t("menu.microphoneSettings"),
    click: openMicrophoneSettings,
  };
  if (!audioInputs) {
    return {
      label: t("settings.dictation.microphone.label"),
      submenu: [settingsRow],
    };
  }

  const systemDefault: AudioDevice = {
    deviceId: DEFAULT_DEVICE_ID,
    label: audioInputs.defaultDeviceName
      ? t("settings.dictation.microphone.systemDefaultWithName", {
          deviceName: audioInputs.defaultDeviceName,
        })
      : t("settings.dictation.microphone.systemDefault"),
  };
  const devices = [...audioInputs.devices].sort((a, b) =>
    a.label.localeCompare(b.label),
  );
  const connected = [systemDefault, ...devices];
  const chain = priority ?? [];
  const activeId = resolveActiveMicrophone(chain, connected);

  return {
    label: t("settings.dictation.microphone.label"),
    submenu: [
      ...connected.map(
        (device): MenuItemConstructorOptions => ({
          label: deviceMenuLabel(device.label),
          type: "radio",
          checked: device.deviceId === activeId,
          enabled: idle,
          click: () => {
            if (device.deviceId === activeId) return;
            setPriority(
              promoteAmongConnected(
                mergeConnectedMicrophones(chain, connected),
                { deviceId: device.deviceId, name: device.label },
                connected,
              ),
            );
          },
        }),
      ),
      { type: "separator" },
      settingsRow,
    ],
  };
}

/**
 * "Languages ›": auto-detect, then each remembered language as a checkbox
 * (selected ones checked). Unchecking keeps a language listed, so it can be
 * switched on again here. While auto-detect is on, the language rows keep
 * their checks but are disabled, as in Settings. All rows are disabled while
 * recording; a change applies to the next dictation.
 */
export function buildLanguagesMenu({
  t,
  dictation,
  idle,
  toggleLanguage,
  setAutoDetect,
  openLanguageSettings,
}: {
  t: Translate;
  dictation: NonNullable<AppSettingsData["dictation"]>;
  idle: boolean;
  toggleLanguage: (code: string) => void;
  setAutoDetect: (enabled: boolean) => void;
  openLanguageSettings: () => void;
}): MenuItemConstructorOptions {
  const { autoDetectEnabled, languages } = dictation;
  // usedLanguages always holds the active languages too.
  const remembered = (dictation.usedLanguages ?? languages)
    .filter((code) =>
      AVAILABLE_LANGUAGES.some((language) => language.value === code),
    )
    .map((code) => ({ code, label: languageNameWithoutFlag(code) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const languageRowsEnabled =
    idle && (!autoDetectEnabled || languages.length === 0);

  return {
    label: t("settings.dictation.language.languagesLabel"),
    submenu: [
      {
        label: t("settings.dictation.language.autoDetect.label"),
        type: "checkbox",
        checked: autoDetectEnabled || languages.length === 0,
        enabled: idle && languages.length > 0,
        click: () => setAutoDetect(!autoDetectEnabled),
      },
      ...(remembered.length > 0 ? [{ type: "separator" as const }] : []),
      ...remembered.map(
        ({ code, label }): MenuItemConstructorOptions => ({
          label,
          type: "checkbox",
          checked: languages.includes(code),
          enabled: languageRowsEnabled,
          click: () => toggleLanguage(code),
        }),
      ),
      { type: "separator" },
      { label: t("menu.chooseLanguages"), click: openLanguageSettings },
    ],
  };
}

/**
 * Copy the latest transcript (what the paste-last shortcut pastes) to the
 * clipboard. Re-reads the database, so a stale menu copies nothing wrong.
 */
async function copyLastTranscript(): Promise<void> {
  try {
    const latest = await getLatestTranscription();
    if (!latest?.text?.trim()) {
      return;
    }
    clipboard.writeText(latest.text);
    logger.main.info("Copied last transcript from a menu");
  } catch (error) {
    logger.main.error("Failed to copy last transcript", error);
  }
}

function logFailure(action: string) {
  return (error: unknown) =>
    logger.main.error(`Failed to ${action} from a menu`, error);
}

/** What the shared items show that needs I/O to read. */
export interface QuickMenuItems {
  microphone: MenuItemConstructorOptions;
  languages: MenuItemConstructorOptions;
  copyLastTranscript: MenuItemConstructorOptions;
  // Null when "Show widget while inactive" is off.
  hideWidget: MenuItemConstructorOptions | null;
}

/**
 * The items the tray menu and the widget's right-click menu share. Both
 * menus are built when they open, so this reads the settings and the last
 * transcript fresh each time.
 */
export async function loadQuickMenuItems({
  t,
  settingsService,
  windowManager,
  idle,
}: {
  t: Translate;
  settingsService: SettingsService;
  windowManager: WindowManager;
  // False while a recording is in progress.
  idle: boolean;
}): Promise<QuickMenuItems> {
  const [preferences, recording, dictation, latest] = await Promise.all([
    settingsService.getPreferences(),
    settingsService.getRecordingSettings(),
    settingsService.getDictationSettings(),
    getLatestTranscription().catch((error) => {
      logger.main.warn("Failed to read last transcript for a menu", error);
      return null;
    }),
  ]);
  const openDictationSettings = () =>
    windowManager.showMainWindowRoute("/settings/dictation");

  return {
    microphone: buildMicrophoneMenu({
      t,
      audioInputs: audioInputRegistry.get(),
      priority: recording?.microphonePriority,
      idle,
      setPriority: (priority) =>
        void settingsService
          .setMicrophonePriority(priority)
          .catch(logFailure("set the microphone")),
      openMicrophoneSettings: openDictationSettings,
    }),
    languages: buildLanguagesMenu({
      t,
      dictation,
      idle,
      toggleLanguage: (code) =>
        void settingsService
          .toggleDictationLanguage(code)
          .catch(logFailure("toggle a language")),
      setAutoDetect: (enabled) =>
        void settingsService
          .setDictationAutoDetect(enabled)
          .catch(logFailure("set auto-detect")),
      openLanguageSettings: openDictationSettings,
    }),
    copyLastTranscript: {
      label: t("tray.copyLastTranscript"),
      enabled: Boolean(latest?.text?.trim()),
      click: () => void copyLastTranscript(),
    },
    hideWidget: buildHideWidgetItem(
      t,
      windowManager,
      preferences.showWidgetWhileInactive,
    ),
  };
}
