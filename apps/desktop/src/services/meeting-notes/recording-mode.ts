import type { RecordingProcessing } from "../../db/note-recordings";
import { noteOwnerUserId } from "../../db/user-data-account";

export interface RecordingMode {
  processing: RecordingProcessing;
  /** The user that owns the recording, as for a new note; null = none. */
  ownerUserId: string | null;
  /** The user whose sign-in uploads the recording; set only for "cloud". */
  uploadUserId: string | null;
}

/** How a new recording is processed: with a user on the server, else here. */
export const recordingMode = (uploadUserId: string | null): RecordingMode => ({
  processing: uploadUserId === null ? "local" : "cloud",
  ownerUserId: noteOwnerUserId(),
  uploadUserId,
});
