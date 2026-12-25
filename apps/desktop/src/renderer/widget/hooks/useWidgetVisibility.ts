import { useEffect, useRef, useState } from "react";
import { api } from "@/trpc/react";
import type { RecordingState } from "@/types/recording";

export const useWidgetVisibility = ({
  recordingState,
  isNoteRecording,
  hasPendingDraft,
  hasVisibleNotification,
  notificationSequence,
}: {
  recordingState: RecordingState;
  /** Also while the rest of the recording is being saved. */
  isNoteRecording: boolean;
  hasPendingDraft: boolean;
  hasVisibleNotification: boolean;
  notificationSequence: number;
}) => {
  const [showWhileInactive, setShowWhileInactive] = useState<boolean | null>(
    null,
  );
  const { mutate: setVisible } = api.widget.setVisible.useMutation();

  api.settings.widgetVisibilityPreference.useSubscription(undefined, {
    onData: setShowWhileInactive,
    onError: (error) => {
      console.error("Widget visibility preference subscription error", error);
    },
  });

  const hasVisibleContent =
    recordingState !== "idle" ||
    isNoteRecording ||
    hasPendingDraft ||
    hasVisibleNotification;
  const shouldShowWidget = showWhileInactive === true || hasVisibleContent;
  const hasActiveRecording =
    recordingState === "starting" || recordingState === "recording";

  // A new content reason must also reassert an already-visible Windows window's
  // z-order. Track only those edges so FSM progress does not generate extra IPC.
  const previousStateRef = useRef({
    initialized: false,
    shouldShowWidget,
    hasActiveRecording,
    hasPendingDraft,
    notificationSequence,
  });

  useEffect(() => {
    const previous = previousStateRef.current;
    const visibilityChanged =
      !previous.initialized || previous.shouldShowWidget !== shouldShowWidget;
    const contentNeedsReassertion =
      (!previous.hasActiveRecording && hasActiveRecording) ||
      (!previous.hasPendingDraft && hasPendingDraft) ||
      previous.notificationSequence !== notificationSequence;

    previousStateRef.current = {
      initialized: true,
      shouldShowWidget,
      hasActiveRecording,
      hasPendingDraft,
      notificationSequence,
    };

    if (!visibilityChanged && !contentNeedsReassertion) {
      return;
    }

    setVisible({
      visible: shouldShowWidget,
    });
  }, [
    hasActiveRecording,
    hasPendingDraft,
    notificationSequence,
    setVisible,
    shouldShowWidget,
  ]);
};
