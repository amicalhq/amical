import type { RecordingLifecycle } from "../lifecycle/runtime";
import { logger } from "../logger";
import type { WindowManager } from "./window-manager";

/**
 * Returns a function for a widget page that runs but no longer gets input:
 * it reloads the page, which gives it a new input channel. The page also
 * captures the microphone, so the reload waits until no dictation is active.
 *
 * This is a workaround for a Chromium fault that happens almost only on macOS
 * 26 and older. TODO: when all users are on macOS 27, remove it together with
 * `lastNotification` in the recording router.
 */
export function createWidgetReloader(
  windowManager: Pick<WindowManager, "getWidgetWindow">,
  lifecycle: Pick<RecordingLifecycle, "getSnapshot" | "onSnapshot">,
): () => void {
  let pending = false;

  const reloadWhenIdle = (): void => {
    if (!pending) return;
    if (lifecycle.getSnapshot().projection.publicState !== "idle") return;
    pending = false;
    logger.main.warn("Reloading the widget: its page no longer gets input");
    windowManager.getWidgetWindow()?.webContents.reload();
  };

  lifecycle.onSnapshot(reloadWhenIdle);
  return () => {
    pending = true;
    reloadWhenIdle();
  };
}
