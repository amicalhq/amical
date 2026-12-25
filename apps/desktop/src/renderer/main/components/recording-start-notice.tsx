import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { NoteNotice } from "@/renderer/main/pages/notes/components/note-notice";
import {
  AppSettingsButton,
  SystemSettingsButton,
} from "@/renderer/main/pages/notes/components/notice-actions";
import type { StartFailure } from "@/services/note-recording/service";
import { startFailureMessage } from "./start-failure";

/** Why a click on Record did not start a recording. */
export function RecordingStartNotice({
  failure,
  onRecordInNewNote,
}: {
  failure: StartFailure;
  onRecordInNewNote: () => void;
}) {
  const { t } = useTranslation();
  const { tone, title, description, settings } = startFailureMessage(failure);
  return (
    <NoteNotice
      tone={tone}
      title={t(title.key, title.params)}
      description={description && t(description.key, description.params)}
    >
      {settings === "speechModels" && <AppSettingsButton page={settings} />}
      {settings === "microphoneAccess" && (
        <SystemSettingsButton page={settings} />
      )}
      {failure.reason === "note_full" && (
        <Button variant="outline" size="sm" onClick={onRecordInNewNote}>
          {t("settings.notes.meeting.start.recordInNewNote")}
        </Button>
      )}
    </NoteNotice>
  );
}
