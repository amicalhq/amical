import { Menu, type MenuItemConstructorOptions } from "electron";
import type { WindowManager } from "../core/window-manager";
import type { SettingsService } from "../../services/settings-service";
import type { RecordingLifecycle } from "../lifecycle/runtime";
import { initMainI18n } from "../../i18n/main";
import { getApplicationLocale } from "../../i18n/application-locale";
import { loadQuickMenuItems, type Translate } from "./quick-menu";

// A display-language change needs a restart, so one instance is enough.
let translate: Promise<Translate> | null = null;
function getTranslate(): Promise<Translate> {
  translate ??= initMainI18n(getApplicationLocale()).then((i18n) =>
    i18n.t.bind(i18n),
  );
  return translate;
}

/**
 * Show the widget's right-click menu at the cursor and resolve when it
 * closes. Shown only while recording is idle and onboarding is closed.
 */
export async function showWidgetContextMenu({
  windowManager,
  settingsService,
  recordingLifecycle,
}: {
  windowManager: WindowManager;
  settingsService: SettingsService;
  recordingLifecycle: RecordingLifecycle;
}): Promise<void> {
  const widgetWindow = windowManager.getWidgetWindow();
  if (
    !widgetWindow ||
    widgetWindow.isDestroyed() ||
    windowManager.isOnboardingOpen() ||
    recordingLifecycle.getSnapshot().projection.publicState !== "idle"
  ) {
    return;
  }

  const t = await getTranslate();
  const items = await loadQuickMenuItems({
    t,
    settingsService,
    windowManager,
    idle: true,
  });
  const template: MenuItemConstructorOptions[] = [
    items.microphone,
    items.languages,
    { type: "separator" },
    items.copyLastTranscript,
    { type: "separator" },
    ...(items.hideWidget ? [items.hideWidget] : []),
    {
      label: t("menu.settings"),
      click: () => windowManager.showMainWindowRoute("/settings/preferences"),
    },
  ];

  await new Promise<void>((resolve) => {
    Menu.buildFromTemplate(template).popup({
      window: widgetWindow,
      callback: () => resolve(),
    });
  });
}
