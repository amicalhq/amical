import type { RecordingNotice } from "@/services/note-recording/recording-notices";
import type { I18nText } from "@/types/widget-notification";
import type { SYSTEM_SETTINGS } from "./settings-pages";

/** What the note page and the widget say of a recording. */
export function recordingNoticeMessage(
  notice: Exclude<RecordingNotice, { kind: "time_left" }>,
): {
  tone: "warning" | "error";
  title: I18nText["key"];
  description: I18nText["key"];
  /** Where the user can correct it. */
  settings?: keyof typeof SYSTEM_SETTINGS;
} {
  switch (notice.kind) {
    case "no_system_audio":
      return {
        tone: "warning",
        title: "settings.notes.meeting.notice.noSystemAudio",
        description: notice.supported
          ? "settings.notes.meeting.notice.noSystemAudioDescription"
          : "settings.notes.meeting.notice.systemAudioUnsupported",
        settings: notice.supported ? "systemAudioAccess" : undefined,
      };
    case "system_audio_unavailable":
      return {
        tone: "warning",
        title: "settings.notes.meeting.notice.noSystemAudio",
        description: "settings.notes.meeting.notice.systemAudioLost",
      };
    case "silent_microphone":
      return {
        tone: "warning",
        title: "settings.notes.meeting.notice.silentMicrophone",
        description:
          "settings.notes.meeting.notice.silentMicrophoneDescription",
        settings: "soundInput",
      };
    case "stopped":
      return notice.reason === "disk_full"
        ? {
            tone: "error",
            title: "settings.notes.meeting.notice.diskFull",
            description: "settings.notes.meeting.notice.diskFullDescription",
          }
        : {
            tone: "error",
            title: "settings.notes.meeting.notice.writeFailed",
            description: "settings.notes.meeting.notice.writeFailedDescription",
          };
  }
}
