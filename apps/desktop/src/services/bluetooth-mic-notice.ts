import { EventEmitter } from "node:events";
import { v4 as uuid } from "uuid";
import { logger } from "../main/logger";
import type { DesktopRecordingLifecycle } from "../main/lifecycle/live";
import type { SettingsService } from "./settings-service";
import { isBluetoothMicLabel } from "../utils/audio-devices";
import {
  WIDGET_NOTIFICATION_CONFIG,
  type WidgetNotification,
} from "../types/widget-notification";

// Shown at most this often per device, and at most once per app launch.
const MAX_SHOWS = 3;

// Main-to-widget channel for the tip; the recording router's
// widgetNotifications subscription forwards it.
const emitter = new EventEmitter();

export const bluetoothMicNotices = {
  onNotice(listener: (notification: WidgetNotification) => void): () => void {
    emitter.on("notice", listener);
    return () => {
      emitter.off("notice", listener);
    };
  },
};

/**
 * When a dictation with a Bluetooth mic pastes (the helper confirmed it, so
 * there is no missed-paste toast) and showed no other toast, show a tip that
 * a built-in or wired mic works better. Drafts never confirm a paste.
 * Onboarding test dictations are skipped and not counted. After the first
 * such dictation the watcher stops for this launch. Returns a stop function.
 */
export function watchBluetoothMic({
  lifecycle,
  settingsService,
  isOnboardingOpen,
}: {
  lifecycle: DesktopRecordingLifecycle;
  settingsService: SettingsService;
  isOnboardingOpen: () => boolean;
}): () => void {
  // The latest session's mic and whether it showed a toast. The paste
  // answer can arrive after the session ends.
  let session: { id: string; microphone?: string; notified: boolean } | null =
    null;

  const show = async () => {
    const count = await settingsService.getBluetoothMicNoticeCount();
    if (count >= MAX_SHOWS) return;
    await settingsService.setBluetoothMicNoticeCount(count + 1);
    const config = WIDGET_NOTIFICATION_CONFIG.bluetooth_mic;
    emitter.emit("notice", {
      id: uuid(),
      type: "bluetooth_mic",
      tone: "info",
      title: config.title,
      description: config.description,
      primaryAction: config.primaryAction,
      timestamp: Date.now(),
    } satisfies WidgetNotification);
  };

  const unsubscribers = [
    lifecycle.onSnapshot((snapshot) => {
      if (!snapshot.sessionId) return;
      if (session?.id !== snapshot.sessionId) {
        session = { id: snapshot.sessionId, notified: false };
      }
      session.microphone = snapshot.metadata?.microphone ?? session.microphone;
    }),
    lifecycle.onNotification(() => {
      if (session) session.notified = true;
    }),
    lifecycle.onSessionPasteConfirmed((sessionId) => {
      if (
        session?.id !== sessionId ||
        session.notified ||
        !session.microphone ||
        !isBluetoothMicLabel(session.microphone) ||
        isOnboardingOpen()
      ) {
        return;
      }
      stop();
      show().catch((error) =>
        logger.main.warn("Bluetooth mic tip failed", error),
      );
    }),
  ];

  function stop() {
    unsubscribers.forEach((unsubscribe) => unsubscribe());
    unsubscribers.length = 0;
  }

  return stop;
}
