import { shell, type BrowserWindow } from "electron";

function isExternal(url: string, devServerUrl: string | undefined): boolean {
  try {
    const parsed = new URL(url);
    // The app's own dev-server origin is NOT external. Vite full reloads
    // (e.g. on i18n/JSON edits HMR can't hot-patch) navigate the window to
    // http://localhost:<port>, which would otherwise match the http: rule
    // below and get pushed to the default browser — stealing focus with a
    // localhost tab on every reload. Keep same-origin navigations in-window.
    if (devServerUrl && parsed.origin === new URL(devServerUrl).origin) {
      return false;
    }
    return ["http:", "https:", "mailto:", "tel:"].includes(parsed.protocol);
  } catch {
    return false;
  }
}

/** Opens external links of a window in the default browser. */
export function openExternalLinksInBrowser(
  { webContents }: BrowserWindow,
  devServerUrl: string | undefined,
): void {
  webContents.setWindowOpenHandler(({ url }) => {
    if (isExternal(url, devServerUrl)) shell.openExternal(url);
    return { action: "deny" };
  });

  // Intercept navigation to external URLs
  webContents.on("will-navigate", (event, url) => {
    if (isExternal(url, devServerUrl)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
}
