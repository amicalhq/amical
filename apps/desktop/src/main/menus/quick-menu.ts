import type { MenuItemConstructorOptions } from "electron";
import type { WindowManager } from "../core/window-manager";
import type { initMainI18n } from "../../i18n/main";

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
