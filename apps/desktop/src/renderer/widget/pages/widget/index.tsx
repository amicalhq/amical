import { FloatingButton } from "./components/FloatingButton";
import { DraftReview } from "./components/DraftReview";
import { useMeetingNotices } from "../../hooks/useMeetingNotices";
import { useWidgetNotifications } from "../../hooks/useWidgetNotifications";
import { useRecordingSettingsSync } from "@/hooks/useRecordingSettingsSync";
import { useHealPendingMicrophone } from "../../hooks/useHealPendingMicrophone";
import { useReportAudioInputs } from "../../hooks/useReportAudioInputs";
import { useDraftReview } from "../../hooks/useDraftReview";
import { useWidgetVisibility } from "../../hooks/useWidgetVisibility";
import { useWidgetFeed } from "../../hooks/useWidgetFeed";
import { useCardPresence } from "../../hooks/useCardPresence";
import { WidgetFeedCard } from "../../components/WidgetFeedCard";
import {
  useCanRecordNotes,
  useNoteRecording,
} from "@/hooks/use-note-recording";
import { startFailureOf } from "@/renderer/main/components/start-failure";
import { useRecording } from "@/hooks/useRecording";
import { api } from "@/trpc/react";

export function WidgetPage() {
  // Hosted at the widget root (always mounted) so the mic keeps capturing
  // whichever surface is shown — the FAB OR the draft review window. This is
  // what lets you re-dictate while a draft preview is open without losing audio.
  const recording = useRecording();
  const draft = useDraftReview();
  const note = useNoteRecording();
  const canRecord = useCanRecordNotes();
  const startNote = api.noteRecording.start.useMutation();

  // Pass the live recording state so a new press clears any stale notification
  // toast from the previous session before it can bleed into this recording.
  const { hasVisibleNotification: hasVisibleToast, notificationSequence } =
    useWidgetNotifications(recording.recordingStatus.state);
  const { hasVisibleNotice } = useMeetingNotices({
    startFailure: startFailureOf(startNote),
    onStartFailureClosed: startNote.reset,
    recordingId: note?.recordingId,
    hidden: draft.review !== null,
  });
  const hasVisibleNotification = hasVisibleToast || hasVisibleNotice;
  const feed = useWidgetFeed({
    recordingState: recording.recordingStatus.state,
    hasVisibleToast: hasVisibleNotification,
    hasPendingDraft: draft.review !== null,
  });
  // A closing card stays on screen while it shrinks back into the FAB.
  const feedCard = useCardPresence(feed.card);
  useWidgetVisibility({
    recordingState: recording.recordingStatus.state,
    isNoteRecording: note !== null,
    hasPendingDraft: draft.review !== null,
    hasVisibleNotification: hasVisibleNotification || feedCard.card !== null,
    notificationSequence: notificationSequence + feed.showSequence,
  });
  useRecordingSettingsSync();
  useHealPendingMicrophone();
  useReportAudioInputs(recording.recordingStatus.state);

  return (
    <div className="flex flex-col items-center">
      {draft.review && (
        <DraftReview
          text={draft.review.text}
          onInsert={draft.insert}
          onDismiss={draft.dismiss}
          onCopy={draft.copy}
          recordingStatus={recording.recordingStatus}
          audioLevelRef={recording.audioLevelRef}
          hasPill={note !== null}
        />
      )}
      {feedCard.card && (
        // Above the FAB, in the space the toasts use. The slot spans the window
        // above that, less room for the card's shadow, so a tall card scrolls.
        <div className="pointer-events-none fixed inset-x-0 top-3 bottom-10 flex items-end justify-center">
          <WidgetFeedCard
            key={feedCard.card.item.id}
            {...feedCard.card}
            closing={feedCard.closing}
          />
        </div>
      )}
      {/* The review takes the place of the pill, but not of a recording. */}
      {(!draft.review || note) && (
        <FloatingButton
          recordingStatus={recording.recordingStatus}
          audioLevelRef={recording.audioLevelRef}
          startRecording={recording.startRecording}
          stopRecording={recording.stopRecording}
          dismissRecording={recording.dismissRecording}
          hintAllowed={
            !hasVisibleNotification &&
            feedCard.card === null &&
            draft.review === null
          }
          note={note}
          recordNote={
            canRecord
              ? {
                  starting: startNote.isPending,
                  start: () => startNote.mutate(undefined),
                }
              : null
          }
          reviewOpen={draft.review !== null}
        />
      )}
    </div>
  );
}
