import { type BrowserWindow, screen } from "electron";
import type { SettingsService } from "../../../services/settings-service";
import { logger } from "../../logger";

export function getMainWindowBounds(saved?: Electron.Rectangle) {
  if (
    !saved ||
    ![saved.x, saved.y, saved.width, saved.height].every(
      (value) => Number.isInteger(value) && Math.abs(value) <= 0x7fffffff,
    ) ||
    saved.width <= 0 ||
    saved.height <= 0
  ) {
    return {
      useContentSize: true,
      width: 1200,
      height: Math.min(
        800,
        screen.getPrimaryDisplay().workAreaSize.height - 40,
      ),
    };
  }

  // The previous display may have moved, changed resolution or been unplugged.
  const area = screen.getDisplayMatching(saved).workArea;
  const width = Math.min(saved.width, area.width);
  const height = Math.min(saved.height, area.height);
  return {
    // getNormalBounds includes the frame. Adding it again grows the window on each open.
    useContentSize: false,
    x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
    width,
    height,
  };
}

export function trackMainWindowBounds(
  window: BrowserWindow,
  settings: SettingsService,
): void {
  let pending: ReturnType<typeof setTimeout> | undefined;
  const save = async () => {
    if (window.isDestroyed()) return;
    try {
      // Capture before the first await: close is followed by destruction.
      const mainWindow = window.getNormalBounds();
      await settings.setUISettings({ mainWindow });
    } catch (error) {
      logger.main.warn("Failed to persist main window bounds", { error });
    }
  };

  const schedule = () => {
    clearTimeout(pending);
    pending = setTimeout(() => void save(), 250);
  };
  window.on("move", schedule);
  window.on("resize", schedule);
  window.on("close", () => {
    clearTimeout(pending);
    void save();
  });
  window.on("closed", () => clearTimeout(pending));
}
