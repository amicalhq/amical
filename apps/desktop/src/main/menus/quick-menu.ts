import type { MenuItemConstructorOptions } from "electron";
import type { WindowManager } from "../core/window-manager";
import type { initMainI18n } from "../../i18n/main";
import type { AudioInputsSnapshot } from "../../services/audio-input-registry";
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
export function buildHideWidgetItem(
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
