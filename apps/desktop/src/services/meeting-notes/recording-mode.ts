import type { RecordingProcessing } from "../../db/note-recordings";
import { noteOwnerAccountId } from "../../db/user-data-account";

export interface RecordingMode {
  processing: RecordingProcessing;
  /** The account that owns the recording, as for a new note; null = none. */
  ownerAccountId: string | null;
  /** The user whose sign-in uploads the recording; set only for "cloud". */
  uploadUserId: string | null;
}

/** How a new recording is processed: with a user on the server, else here. */
export const recordingMode = (uploadUserId: string | null): RecordingMode => ({
  processing: uploadUserId === null ? "local" : "cloud",
  ownerAccountId: noteOwnerAccountId(),
  uploadUserId,
});
