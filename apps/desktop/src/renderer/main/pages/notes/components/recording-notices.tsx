import { useTranslation } from "react-i18next";
import { useNoteRecording } from "@/hooks/use-note-recording";
import { cn } from "@/lib/utils";
import { api } from "@/trpc/react";
import type { RecordingNotice } from "@/services/note-recording/recording-notices";
import { formatElapsed } from "@/utils/format-elapsed";
import { NoteNotice } from "./note-notice";
import { SystemSettingsButton } from "./notice-actions";
import { recordingNoticeMessage } from "./recording-notice-message";

/** What the user is to know of the recording that runs, or that just ended. */
export function RecordingNotices({
  noteId,
  notices,
  className,
}: {
  noteId: string;
  notices: RecordingNotice[];
  className?: string;
}) {
  const close = api.noteRecording.closeNotice.useMutation();
  if (notices.length === 0) return null;
  return (
    <div className={cn("mx-4 mb-3 space-y-2", className)}>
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
  if (notice.kind === "time_left") {
    return (
      <NoteNotice
        tone="warning"
        title={<StopsIn />}
        description={t("settings.notes.meeting.start.noteFullDescription")}
        onClose={onClose}
      />
    );
  }
  const { tone, title, description, settings } = recordingNoticeMessage(notice);
  return (
    <NoteNotice
      tone={tone}
      title={t(title)}
      description={t(description)}
      // Without system audio for the whole recording, so without a close button.
      onClose={notice.kind === "no_system_audio" ? undefined : onClose}
    >
      {settings && <SystemSettingsButton page={settings} />}
    </NoteNotice>
  );
}

/** Counts down until the recording stops; a pause holds it. */
function StopsIn() {
  const { t } = useTranslation();
  const timeLeftMs = useNoteRecording()?.timeLeftMs;
  if (!timeLeftMs) return null;
  return (
    // A timer, so a screen reader does not read each second.
    <span role="timer" className="tabular-nums">
      {t("settings.notes.meeting.notice.stopsIn", {
        time: formatElapsed(timeLeftMs),
      })}
    </span>
  );
}
