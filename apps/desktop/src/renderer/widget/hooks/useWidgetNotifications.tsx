import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/trpc/react";
import {
  WIDGET_NOTIFICATION_TIMEOUT,
  WIDGET_NOTIFICATION_CONFIG,
  type WidgetNotificationAction,
  type WidgetNotification,
} from "@/types/widget-notification";
import type { RecordingState } from "@/types/recording";
import errorChimeUrl from "@/assets/error-chime.mp3";
import { WidgetToast } from "../components/WidgetToast";
import { setPassThroughReason } from "../pass-through";

export const useWidgetNotifications = (recordingState: RecordingState) => {
  const navigateMainWindow = api.widget.navigateMainWindow.useMutation();
  const undoLearnedVocabulary = api.vocabulary.undoLearned.useMutation();
  const openWebSession = api.auth.openWebSession.useMutation();
  const copyText = api.recording.copyText.useMutation();
  const trackEvent = api.telemetry.trackEvent.useMutation();
  const activeToastIdsRef = useRef<Set<string | number>>(new Set());
  const [hasVisibleNotification, setHasVisibleNotification] = useState(false);
  const [notificationSequence, setNotificationSequence] = useState(0);
  const prevRecordingStateRef = useRef<RecordingState>(recordingState);

  const handleActionClick = async (action: WidgetNotificationAction) => {
    if (action.command?.kind === "undoLearnedVocabulary") {
      undoLearnedVocabulary.mutate({ entries: action.command.entries });
    } else if (action.command?.kind === "openWebSession") {
      openWebSession.mutate({ returnPath: action.command.returnPath });
    } else if (action.command?.kind === "copyText") {
      copyText.mutate(action.command.text);
    } else if (action.navigateTo) {
      navigateMainWindow.mutate({ route: action.navigateTo });
    } else if (action.externalUrl) {
      await window.electronAPI.openExternal(action.externalUrl);
    }
  };

  const showNotificationToast = (
    notification: Pick<
      WidgetNotification,
      | "type"
      | "tone"
      | "title"
      | "description"
      | "subDescription"
      | "traceId"
      | "primaryAction"
      | "secondaryAction"
    >,
    duration = WIDGET_NOTIFICATION_TIMEOUT,
  ) => {
    const description =
      notification.description ??
      WIDGET_NOTIFICATION_CONFIG[notification.type].description;

    // Same cleanup whether the toast is dismissed or auto-closes.
    const handleToastClosed = () => {
      activeToastIdsRef.current.delete(createdToastId);
      setHasVisibleNotification(activeToastIdsRef.current.size > 0);
    };
    const createdToastId = toast.custom(
      (toastId) => (
        <WidgetToast
          title={notification.title}
          description={description}
          tone={notification.tone}
          subDescription={notification.subDescription}
          traceId={notification.traceId}
          primaryAction={notification.primaryAction}
          secondaryAction={notification.secondaryAction}
          onActionClick={(action) => {
            handleActionClick(action);
            toast.dismiss(toastId);
          }}
          onCopy={(text) => copyText.mutate(text)}
          onDismiss={() => toast.dismiss(toastId)}
        />
      ),
      {
        unstyled: true,
        duration,
        onDismiss: handleToastClosed,
        onAutoClose: handleToastClosed,
      },
    );
    activeToastIdsRef.current.add(createdToastId);
    setHasVisibleNotification(true);
  };

  const playErrorChime = (
    notification: Pick<WidgetNotification, "type" | "tone">,
  ) => {
    // No chime for the duration warning: it shows during recording, when
    // the system output is usually muted and the mic would record the chime.
    // No chime for the auto-stop: the stop sound already plays at that moment.
    if (
      notification.tone === "success" ||
      notification.tone === "info" ||
      notification.type === "recording_duration_warning" ||
      notification.type === "recording_auto_stopped"
    ) {
      return;
    }
    new Audio(errorChimeUrl).play().catch((error) => {
      console.error("Failed to play error chime:", error);
    });
  };

  // Clear any lingering notification toasts the moment a new recording begins.
  // Toasts live for WIDGET_NOTIFICATION_TIMEOUT (7s), so without this a "No
  // speech detected" (or other error) toast from the previous session stays on
  // screen and bleeds into the next press — making it look like the new
  // recording instantly failed before its own finalize could run. Trigger on
  // entering any active state (not just "starting"): idle→starting→recording
  // can land in a single render, so "starting" alone may never be observed.
  useEffect(() => {
    const isActive = (s: RecordingState) =>
      s === "starting" || s === "recording";
    const prev = prevRecordingStateRef.current;
    prevRecordingStateRef.current = recordingState;
    // Only act on the idle→active edge, and only when there's actually
    // something to clear.
    if (
      isActive(recordingState) &&
      !isActive(prev) &&
      activeToastIdsRef.current.size > 0
    ) {
      activeToastIdsRef.current.forEach((id) => toast.dismiss(id));
      activeToastIdsRef.current.clear();
      setHasVisibleNotification(false);
    }
  }, [recordingState]);

  // Linux clips a widget that ignores the mouse to its hit areas, and a toast
  // moves while it opens and closes, so it has none. The whole window takes
  // clicks there while a toast shows, not only a hovered toast.
  useEffect(() => {
    if (window.electronAPI?.platform !== "linux" || !hasVisibleNotification) {
      return;
    }
    setPassThroughReason("toast-visible", true);
    return () => setPassThroughReason("toast-visible", false);
  }, [hasVisibleNotification]);

  api.recording.widgetNotifications.useSubscription(undefined, {
    onData: (notification) => {
      showNotificationToast(notification);
      playErrorChime(notification);
      setNotificationSequence((sequence) => sequence + 1);
      trackEvent.mutate({
        event: "widget_notification_shown",
        payload: {
          notification_type: notification.type,
          error_code: notification.errorCode,
          trace_id: notification.traceId,
        },
      });
    },
    onError: (error) => {
      console.error("Widget notification subscription error:", error);
    },
  });

  return { hasVisibleNotification, notificationSequence };
};
