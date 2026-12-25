import type { StartFailure } from "@/services/note-recording/service";
import type { I18nText } from "@/types/widget-notification";

const text = (key: I18nText["key"], params?: I18nText["params"]) => ({
  key,
  params,
});
const failed = text("settings.notes.meeting.start.failed");

/** Why the last start did not give a recording; null when it did. */
export const startFailureOf = (start: {
  isError: boolean;
  data?: { failure: StartFailure | null };
}): StartFailure | null =>
  start.isError ? { reason: "capture_failed" } : (start.data?.failure ?? null);

/** What the note page and the widget say when a recording did not start. */
export function startFailureMessage(failure: StartFailure): {
  tone: "warning" | "error";
  title: I18nText;
  description?: I18nText;
  /** Where the user can correct it. */
  settings?: "speechModels" | "microphoneAccess";
} {
  switch (failure.reason) {
    case "note_full":
      return {
        tone: "warning",
        title: text("settings.notes.meeting.start.noteFull"),
        description: text("settings.notes.meeting.start.noteFullDescription"),
      };
    case "disk_full":
      return {
        tone: "error",
        title: text("settings.notes.meeting.start.diskFull"),
        description: text("settings.notes.meeting.start.diskFullDescription"),
      };
    case "speech_model_not_downloaded":
      return {
        tone: "warning",
        title: text("settings.notes.meeting.start.speechModelNotDownloaded", {
          model: failure.model,
        }),
        settings: "speechModels",
      };
    case "speech_model_not_selected":
      return {
        tone: "warning",
        title: text("settings.notes.meeting.start.speechModelNotSelected"),
        settings: "speechModels",
      };
    case "local_models_unsupported":
      return {
        tone: "warning",
        title: text("settings.notes.meeting.start.localModelsUnsupported"),
        settings: "speechModels",
      };
    case "microphone_denied":
      return {
        tone: "warning",
        title: failed,
        description: text("settings.notes.meeting.start.microphoneDenied"),
        settings: "microphoneAccess",
      };
    case "already_recording":
      return {
        tone: "error",
        title: failed,
        description: text("settings.notes.meeting.start.alreadyRecording"),
      };
    case "note_missing":
      return {
        tone: "error",
        title: failed,
        description: text("settings.notes.meeting.start.noteMissing"),
      };
    case "not_available":
      return {
        tone: "error",
        title: failed,
        description: text("settings.notes.meeting.start.notAvailable"),
      };
    case "capture_failed":
      return {
        tone: "error",
        title: failed,
        description: text("settings.notes.meeting.start.tryAgain"),
      };
  }
}
