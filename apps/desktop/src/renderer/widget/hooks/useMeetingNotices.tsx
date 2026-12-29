import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { startFailureMessage } from "@/renderer/main/components/start-failure";
import { recordingNoticeMessage } from "@/renderer/main/pages/notes/components/recording-notice-message";
import {
  APP_SETTINGS,
  SYSTEM_SETTINGS,
} from "@/renderer/main/pages/notes/components/settings-pages";
import type { StartFailure } from "@/services/note-recording/service";
import { api } from "@/trpc/react";
import type { MeetingNotice } from "@/types/meeting-notice";
import type { I18nText, LocalizedText } from "@/types/widget-notification";
import { formatDuration } from "@/utils/format-elapsed";
import { WidgetToast } from "../components/WidgetToast";

/** For a card that only informs. */
const SHORT_CARD_MS = 8_000;
const START_FAILURE_ID = "start-failure";

const ICONS = {
  warning: <TriangleAlert className="mt-px text-warn size-4 shrink-0" />,
  error: <CircleAlert className="mt-px text-destructive size-4 shrink-0" />,
  done: <CircleCheck className="mt-px size-4 shrink-0 text-emerald-600" />,
} satisfies Record<string, ReactNode>;

interface Card {
  id: string;
  icon: keyof typeof ICONS;
  title: LocalizedText;
  description?: LocalizedText;
  button?: { label: I18nText["key"]; onClick: () => void };
  /** Without it, the card stays until the user closes it. */
  durationMs?: number;
  onClose: () => void;
}

/**
 * The messages about a recording, its start and its summary, as cards above
 * the pill. They come during a call: they make no sound, and a dictation does
 * not close them.
 */
export function useMeetingNotices({
  startFailure,
  onStartFailureClosed,
  recordingId,
  hidden,
}: {
  startFailure: StartFailure | null;
  onStartFailureClosed: () => void;
  /** The recording that runs. */
  recordingId: string | undefined;
  /** The review of a draft has the place; the cards wait. */
  hidden: boolean;
}): { hasVisibleNotice: boolean } {
  const { i18n } = useTranslation();
  const [notices, setNotices] = useState<MeetingNotice[]>([]);
  api.meetingNotes.onNotices.useSubscription(undefined, {
    onData: setNotices,
  });
  // A recording that starts in the app ends the message too.
  const closeStartFailure = useEffectEvent(onStartFailureClosed);
  useEffect(() => {
    if (recordingId) closeStartFailure();
  }, [recordingId]);
  const closeNotice = api.meetingNotes.closeNotice.useMutation();
  const openNotesWindow = api.widget.openNotesWindow.useMutation();
  const navigateMainWindow = api.widget.navigateMainWindow.useMutation();
  const openSystemSettings = (page: keyof typeof SYSTEM_SETTINGS) => ({
    label: SYSTEM_SETTINGS[page].label,
    onClick: () =>
      void window.electronAPI.openExternal(SYSTEM_SETTINGS[page].url),
  });

  const cardOf = (notice: MeetingNotice): Card => {
    const { id, noteId } = notice;
    const onClose = () => closeNotice.mutate({ id });
    // The card goes when the window shows the note.
    const openNote = (label: I18nText["key"]) => ({
      label,
      onClick: () => openNotesWindow.mutate({ noteId }),
    });
    if ("noteTitle" in notice) {
      const ready = notice.kind === "summary_ready";
      return {
        id,
        onClose,
        icon: ready ? "done" : "error",
        title: {
          key: ready
            ? "noteRecording.summaryReady"
            : "settings.notes.meeting.summary.failed.default",
        },
        description: notice.noteTitle,
        button: openNote(
          ready ? "widget.notifications.action.view" : "noteRecording.openNote",
        ),
        durationMs: ready ? SHORT_CARD_MS : undefined,
      };
    }
    if (notice.kind === "time_left") {
      const minutesMs = Math.ceil(notice.leftMs / 60_000) * 60_000;
      return {
        id,
        onClose,
        icon: "warning",
        title: {
          key: "settings.notes.meeting.notice.stopsIn",
          params: { time: formatDuration(minutesMs, i18n.language) },
        },
        description: {
          key: "settings.notes.meeting.start.noteFullDescription",
        },
        // The pill counts down.
        durationMs: SHORT_CARD_MS,
      };
    }
    const { tone, title, description, settings } =
      recordingNoticeMessage(notice);
    return {
      id,
      onClose,
      icon: tone,
      title: { key: title },
      // Short: only these two need more than their title, which is the same.
      description:
        notice.kind === "no_system_audio" ||
        notice.kind === "system_audio_unavailable"
          ? { key: description }
          : undefined,
      button: settings
        ? openSystemSettings(settings)
        : openNote("noteRecording.openNote"),
    };
  };

  const startCard = (failure: StartFailure): Card => {
    const { tone, title, description, settings } = startFailureMessage(failure);
    return {
      id: START_FAILURE_ID,
      onClose: onStartFailureClosed,
      icon: tone,
      title,
      description,
      button:
        settings === "speechModels"
          ? {
              label: APP_SETTINGS.speechModels.label,
              onClick: () => {
                const { to, search } = APP_SETTINGS.speechModels.link;
                navigateMainWindow.mutate({
                  route: `${to}?${new URLSearchParams(search)}`,
                });
                onStartFailureClosed();
              },
            }
          : settings && openSystemSettings(settings),
    };
  };

  const cards = hidden
    ? []
    : [
        ...notices.map(cardOf),
        ...(startFailure ? [startCard(startFailure)] : []),
      ];
  // The toast of each card. A card that comes back is a new toast, because the
  // old one can still be on its way out.
  const toasts = useRef(new Map<string, string | number>());
  const ids = cards.map(({ id }) => id).join();
  // The content of a card does not change, so only the ids matter.
  const showCards = useEffectEvent(() => {
    const shown = toasts.current;
    for (const [id, toastId] of shown) {
      if (cards.some((card) => card.id === id)) continue;
      shown.delete(id);
      toast.dismiss(toastId);
    }
    for (const card of cards) {
      if (!shown.has(card.id)) shown.set(card.id, showCard(card));
    }
  });
  useEffect(() => showCards(), [ids]);

  return { hasVisibleNotice: cards.length > 0 };
}

function showCard({
  icon,
  title,
  description,
  button,
  durationMs = Infinity,
  onClose,
}: Card) {
  return toast.custom(
    () => (
      // A card can be less wide than its place.
      <div className="flex w-(--width) justify-center">
        <WidgetToast
          tone="info"
          icon={ICONS[icon]}
          title={title}
          description={description}
          primaryAction={button && { label: { key: button.label } }}
          onActionClick={() => button?.onClick()}
          onDismiss={onClose}
        />
      </div>
    ),
    {
      unstyled: true,
      duration: durationMs,
      // Not with a swipe: ✕ also closes the notice in the main process.
      dismissible: false,
      onAutoClose: onClose,
    },
  );
}
