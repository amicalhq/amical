import { useTranslation } from "react-i18next";
import { api } from "@/trpc/react";
import { formatElapsed } from "@/renderer/note-recording/NoteRecordingPanel";
import type { RecordingNotice } from "@/services/note-recording/recording-notices";
import { VIEW_POLL_MS } from "@/services/note-recording/recording-view";
import { NoteNotice } from "./note-notice";
import { SystemSettingsButton } from "./notice-actions";

/** What the user is to know of the recording that runs, or that just ended. */
export function RecordingNotices({
  noteId,
  notices,
}: {
  noteId: string;
  notices: RecordingNotice[];
}) {
  const close = api.noteRecording.closeNotice.useMutation();
  if (notices.length === 0) return null;
  return (
    <div className="mx-4 mb-3 space-y-2">
      {notices.map((notice) => (
        <Notice
          key={notice.kind}
          notice={notice}
          onClose={() => close.mutate({ noteId, kind: notice.kind })}
        />
      ))}
    </div>
  );
}

function Notice({
  notice,
  onClose,
}: {
  notice: RecordingNotice;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  switch (notice.kind) {
    case "no_system_audio":
      // For the whole recording, so without a close button.
      return (
        <NoteNotice
          tone="warning"
          title={t("settings.notes.meeting.notice.noSystemAudio")}
          description={
            notice.supported
              ? t("settings.notes.meeting.notice.noSystemAudioDescription")
              : t("settings.notes.meeting.notice.systemAudioUnsupported")
          }
        >
          {notice.supported && (
            <SystemSettingsButton page="systemAudioAccess" />
          )}
        </NoteNotice>
      );
    case "silent_microphone":
      return (
        <NoteNotice
          tone="warning"
          title={t("settings.notes.meeting.notice.silentMicrophone")}
          description={t(
            "settings.notes.meeting.notice.silentMicrophoneDescription",
          )}
          onClose={onClose}
        >
          <SystemSettingsButton page="soundInput" />
        </NoteNotice>
      );
    case "time_left":
      return (
        <NoteNotice
          tone="warning"
          title={<StopsIn />}
          description={t("settings.notes.meeting.start.noteFullDescription")}
          onClose={onClose}
        />
      );
    case "stopped": {
      const text = notice.reason === "disk_full" ? "diskFull" : "writeFailed";
      return (
        <NoteNotice
          tone="error"
          title={t(`settings.notes.meeting.notice.${text}`)}
          description={t(`settings.notes.meeting.notice.${text}Description`)}
          onClose={onClose}
        />
      );
    }
  }
}

/** Counts down until the recording stops; a pause holds it. */
function StopsIn() {
  const { t } = useTranslation();
  const { data } = api.noteRecording.view.useQuery(undefined, {
    refetchInterval: VIEW_POLL_MS,
  });
  if (!data) return null;
  return (
    // A timer, so a screen reader does not read each second.
    <span role="timer" className="tabular-nums">
      {t("settings.notes.meeting.notice.stopsIn", {
        time: formatElapsed(data.leftMs),
      })}
    </span>
  );
}
