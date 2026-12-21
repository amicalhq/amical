import type { RecordingProcessing } from "../../db/note-recordings";
import { noteOwnerAccountId } from "../../db/settings-sync/notes";

export interface RecordingMode {
  processing: RecordingProcessing;
  /** The account that owns the recording, as for a new note; null = none. */
  ownerAccountId: string | null;
  /** The user whose sign-in uploads the recording; set only for "cloud". */
  uploadUserId: string | null;
}

interface RecordingModeInputs {
  /** The authenticated user; null when signed out or credentials expired. */
  signedInUserId: string | null;
  /** The selected speech model is the Amical Cloud model. */
  cloudSpeechSelected: boolean;
  /** The cloud path is on: the flag and an endpoint. */
  cloudEnabled: boolean;
}

/**
 * How a new recording is processed. Cloud only when the user is signed in,
 * selected the cloud speech model, and the cloud path is on; else on the
 * device. Expired credentials give "local" with the owner that is kept.
 */
export function resolveRecordingMode({
  signedInUserId,
  cloudSpeechSelected,
  cloudEnabled,
}: RecordingModeInputs): RecordingMode {
  const cloud = signedInUserId !== null && cloudSpeechSelected && cloudEnabled;
  return {
    processing: cloud ? "cloud" : "local",
    ownerAccountId: noteOwnerAccountId(),
    uploadUserId: cloud ? signedInUserId : null,
  };
}
