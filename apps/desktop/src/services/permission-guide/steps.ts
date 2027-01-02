import type { SystemSettingsWindow } from "@amical/types";
import type { PermissionGuideStep } from "../../types/permission-guide";

/**
 * Finds the step of the macOS 27.3 permission list from the sizes of the
 * System Settings windows. Their titles and content need a permission that the
 * app does not have yet.
 */

// Level of the app picker (NSModalPanelWindowLevel). The sheets are on level 0.
const PICKER_LAYER = 8;
// Tooltips and other small windows are not a step.
const MIN_HEIGHT = 100;
const CENTER_TOLERANCE = 8;
// Sheet widths on macOS 27.3: password 260, "Choose Apps" 460, permission 540
const PASSWORD_MAX_WIDTH = 400;
const CHOOSE_APPS_MAX_WIDTH = 500;
const PERMISSION_MAX_WIDTH = 580;

type SettingsScreen =
  | "list"
  | "password"
  | Exclude<PermissionGuideStep, "add" | "remove">;

export function findScreen(
  windows: SystemSettingsWindow[],
): { screen: SettingsScreen; window: SystemSettingsWindow } | null {
  const large = windows.filter((window) => window.height >= MIN_HEIGHT);
  const picker = large.find((window) => window.layer === PICKER_LAYER);
  if (picker) return { screen: "pickApp", window: picker };

  const normal = large.filter((window) => window.layer === 0);
  if (normal.length === 0) return null;
  // Every sheet is narrower than the main window.
  const main = normal.reduce((a, b) => (b.width > a.width ? b : a));
  const sheet = normal.find((window) => window !== main);
  if (!sheet) return { screen: "list", window: main };

  const centerDistance = sheet.x + sheet.width / 2 - (main.x + main.width / 2);
  if (
    Math.abs(centerDistance) > CENTER_TOLERANCE ||
    sheet.width > PERMISSION_MAX_WIDTH
  ) {
    return null;
  }
  return { screen: sheetScreen(sheet), window: sheet };
}

function sheetScreen({ width, height }: SystemSettingsWindow): SettingsScreen {
  if (width < PASSWORD_MAX_WIDTH) return "password";
  if (width < CHOOSE_APPS_MAX_WIDTH) return "wrongChoice";
  // The same sheet grows when it shows the five items to confirm.
  return height > width ? "confirm" : "override";
}

export interface GuideProgress {
  step: PermissionGuideStep | "password";
  /** The user was in "Choose Apps", so the app can be in the list already. */
  choseSomeApps: boolean;
}

export function nextProgress(
  { step, choseSomeApps }: GuideProgress,
  screen: SettingsScreen,
  hasSomeAccess: boolean,
): GuideProgress {
  if (screen === "password") {
    // After the remove step, this is the password to remove the app.
    return {
      step: screen,
      choseSomeApps: choseSomeApps && step !== "remove",
    };
  }
  if (screen !== "list") {
    return {
      step: screen,
      choseSomeApps: choseSomeApps || screen === "wrongChoice",
    };
  }
  return {
    step: choseSomeApps || hasSomeAccess ? "remove" : "add",
    choseSomeApps,
  };
}
