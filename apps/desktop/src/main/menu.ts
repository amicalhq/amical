import path from "node:path";
import { app, Menu, MenuItemConstructorOptions, shell } from "electron";
import { initMainI18n } from "../i18n/main";

export const setupApplicationMenu = async ({
  openSettings,
  openShortcuts,
  checkForUpdates,
  openAllDevTools,
  locale,
}: {
  openSettings: () => void;
  openShortcuts: () => void;
  checkForUpdates?: () => void;
  openAllDevTools?: () => void;
  locale?: string | null;
}) => {
  const i18n = await initMainI18n(locale);
  const t = i18n.t.bind(i18n);

  const menuTemplate: MenuItemConstructorOptions[] = [
    // { role: 'appMenu' } for macOS
    ...(process.platform === "darwin"
      ? ([
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              ...(checkForUpdates
                ? [
                    {
                      label: t("menu.checkForUpdates"),
                      click: () => checkForUpdates(),
                    } as MenuItemConstructorOptions,
                    { type: "separator" as const },
                  ]
                : []),
              {
                label: t("menu.settings"),
                accelerator: "CmdOrCtrl+,",
                click: () => openSettings(),
              },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ] as MenuItemConstructorOptions[])
      : []),
    // { role: 'fileMenu' } for Windows/Linux
    ...(process.platform !== "darwin"
      ? ([
          {
            label: t("menu.file"),
            submenu: [
              {
                label: t("menu.settings"),
                accelerator: "CmdOrCtrl+,",
                click: () => openSettings(),
              },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ] as MenuItemConstructorOptions[])
      : []),
    // { role: 'editMenu' }
    {
      label: t("menu.edit"),
      submenu: [
        { role: "undo" as const },
        { role: "redo" as const },
        { type: "separator" as const },
        { role: "cut" as const },
        { role: "copy" as const },
        { role: "paste" as const },
        ...(process.platform === "darwin"
          ? [
              { role: "pasteAndMatchStyle" as const },
              { role: "delete" as const },
              { role: "selectAll" as const },
              { type: "separator" as const },
              {
                label: t("menu.speech"),
                submenu: [
                  { role: "startSpeaking" as const },
                  { role: "stopSpeaking" as const },
                ],
              },
            ]
          : [
              { role: "delete" as const },
              { type: "separator" as const },
              { role: "selectAll" as const },
            ]),
      ],
    },
    // { role: 'viewMenu' }
    {
      label: t("menu.view"),
      submenu: [
        { role: "reload" as const },
        { role: "forceReload" as const },
        { role: "toggleDevTools" as const },
        ...(openAllDevTools
          ? [
              {
                label: t("menu.openAllDevTools"),
                accelerator: "CmdOrCtrl+Shift+I",
                click: () => openAllDevTools(),
              } as MenuItemConstructorOptions,
            ]
          : []),
        { type: "separator" as const },
        { role: "resetZoom" as const },
        { role: "zoomIn" as const },
        { role: "zoomOut" as const },
        { type: "separator" as const },
        { role: "togglefullscreen" as const },
      ],
    },
    // { role: 'windowMenu' }
    {
      label: t("menu.window"),
      submenu: [
        { role: "minimize" as const },
        { role: "zoom" as const },
        ...(process.platform === "darwin"
          ? [
              { type: "separator" as const },
              { role: "front" as const },
              { type: "separator" as const },
              { role: "window" as const },
              { type: "separator" as const },
              { role: "close" as const },
            ]
          : [{ role: "close" as const }]),
      ],
    },
    {
      role: "help" as const,
      submenu: [
        ...(checkForUpdates
          ? [
              {
                label: t("menu.checkForUpdates"),
                click: () => checkForUpdates(),
              } as MenuItemConstructorOptions,
              { type: "separator" as const },
            ]
          : []),
        {
          label: t("settings.shortcuts.title"),
          click: () => openShortcuts(),
        },
        {
          label: t("settings.sidebar.docs"),
          click: () => void shell.openExternal("https://amical.ai/docs"),
        },
        {
          label: t("settings.sidebar.community"),
          click: () => void shell.openExternal("https://amical.ai/community"),
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  // Add "Version" prefix on macOS About panel
  if (process.platform === "darwin") {
    app.setAboutPanelOptions({
      applicationVersion: t("menu.version", { version: app.getVersion() }),
    });
  }
  // The Linux About dialog shows only what is set here.
  if (process.platform === "linux") {
    app.setAboutPanelOptions({
      applicationName: app.getName(),
      applicationVersion: app.getVersion(),
      iconPath: path.join(
        app.isPackaged ? process.resourcesPath : app.getAppPath(),
        "assets",
        "icon-256x256.png",
      ),
    });
  }
};
