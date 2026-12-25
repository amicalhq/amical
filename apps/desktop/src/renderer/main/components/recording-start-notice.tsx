import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { NoteNotice } from "@/renderer/main/pages/notes/components/note-notice";
import {
  AppSettingsButton,
  SystemSettingsButton,
} from "@/renderer/main/pages/notes/components/notice-actions";
import type { StartFailure } from "@/services/note-recording/service";

const START = "settings.notes.meeting.start";

/** Why a click on Record did not start a recording. */
export function RecordingStartNotice({
  failure,
  onRecordInNewNote,
}: {
  failure: StartFailure;
  onRecordInNewNote: () => void;
}) {
  const { t } = useTranslation();
  switch (failure.reason) {
    case "note_full":
      return (
        <NoteNotice
          tone="warning"
          title={t(`${START}.noteFull`)}
          description={t(`${START}.noteFullDescription`)}
        >
          <Button variant="outline" size="sm" onClick={onRecordInNewNote}>
            {t(`${START}.recordInNewNote`)}
          </Button>
        </NoteNotice>
      );
    case "disk_full":
      return (
        <NoteNotice
          tone="error"
          title={t(`${START}.diskFull`)}
          description={t(`${START}.diskFullDescription`)}
        />
      );
    case "speech_model_not_downloaded":
      return (
        <NoteNotice
          tone="warning"
          title={t(`${START}.speechModelNotDownloaded`, {
            model: failure.model,
          })}
        >
          <AppSettingsButton page="speechModels" />
        </NoteNotice>
      );
    case "speech_model_not_selected":
      return (
        <NoteNotice tone="warning" title={t(`${START}.speechModelNotSelected`)}>
          <AppSettingsButton page="speechModels" />
        </NoteNotice>
      );
    case "local_models_unsupported":
      return (
        <NoteNotice tone="warning" title={t(`${START}.localModelsUnsupported`)}>
          <AppSettingsButton page="speechModels" />
        </NoteNotice>
      );
    case "microphone_denied":
      return (
        <NoteNotice
          tone="warning"
          title={t(`${START}.failed`)}
          description={t(`${START}.microphoneDenied`)}
        >
          <SystemSettingsButton page="microphoneAccess" />
        </NoteNotice>
      );
    case "already_recording":
    case "note_missing":
    case "not_available":
    case "capture_failed":
      return (
        <NoteNotice
          tone="error"
          title={t(`${START}.failed`)}
          description={t(`${START}.${OTHER_REASONS[failure.reason]}`)}
        />
      );
  }
}

const OTHER_REASONS = {
  already_recording: "alreadyRecording",
  note_missing: "noteMissing",
  not_available: "notAvailable",
  capture_failed: "tryAgain",
} as const;
