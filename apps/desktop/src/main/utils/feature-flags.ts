import type { FeatureFlagService } from "@/services/feature-flag-service";
import type { NoteRecordingService } from "@/services/note-recording/service";
import {
  isFeatureFlagEnabled,
  NOTE_WINDOW_FEATURE_FLAG,
} from "@/utils/feature-flags";

/** Its flag, or recording: the widget opens a recording in the note window. */
export async function isNoteWindowEnabled({
  featureFlagService,
  noteRecordingService,
}: {
  featureFlagService: FeatureFlagService;
  noteRecordingService: Pick<NoteRecordingService, "isLocalEnabled"> | null;
}): Promise<boolean> {
  if (noteRecordingService?.isLocalEnabled()) return true;
  const { value } = await featureFlagService.getFlagWithPayload(
    NOTE_WINDOW_FEATURE_FLAG,
  );
  return isFeatureFlagEnabled(value);
}
