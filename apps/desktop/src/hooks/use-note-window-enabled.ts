import { useFeatureFlag } from "@/hooks/useFeatureFlag";
import { useCanRecordNotes } from "@/hooks/use-note-recording";
import { NOTE_WINDOW_FEATURE_FLAG } from "@/utils/feature-flags";

/** The same rule as isNoteWindowEnabled of the main process. */
export function useNoteWindowEnabled(): boolean {
  const flag = useFeatureFlag(NOTE_WINDOW_FEATURE_FLAG);
  const canRecord = useCanRecordNotes();
  return flag.enabled || canRecord;
}
