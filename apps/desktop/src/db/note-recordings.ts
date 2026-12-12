import { and, asc, eq, inArray, isNull, lte } from "drizzle-orm";
import { db } from "./index";
import {
  noteRecordings,
  notes,
  type NewNoteRecording,
  type NoteRecording,
} from "./schema";
import {
  deleteTranscriptsOfRecordings,
  failLocalTranscriptWithoutAudio,
} from "./note-transcripts";
import { visibleNotesWhere, visibleOwnerWhere } from "./settings-sync/notes";
import type { SyncDatabase } from "./settings-sync/types";

export type RecordingProcessing = "local" | "cloud";
export type RecordingAudioState =
  | "capturing"
  | "on_device"
  | "uploaded"
  | "deleted";

// Rows of another owner are kept on the device but never shown.
const ownedWhere = () => visibleOwnerWhere(noteRecordings.accountId);

/**
 * Writes the row of a new recording. False, and no row, when the note is not
 * a note that this user sees (for example, it was deleted meanwhile).
 */
export function insertNoteRecording(row: NewNoteRecording): boolean {
  return db.transaction((tx) => {
    const note = tx
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.id, row.noteId), visibleNotesWhere()))
      .get();
    if (!note) return false;
    tx.insert(noteRecordings).values(row).run();
    return true;
  });
}

/** audioDeleteAfterMs: when the audio of a local recording is deleted. */
export function setNoteRecordingCaptureEnded(
  id: string,
  ended: Pick<NoteRecording, "durationMs" | "audioDeleteAfterMs" | "pauses">,
): void {
  db.update(noteRecordings)
    .set({ audioState: "on_device", ...ended })
    .where(eq(noteRecordings.id, id))
    .run();
}

export function setNoteRecordingAudioState(
  id: string,
  audioState: RecordingAudioState,
): void {
  db.update(noteRecordings)
    .set({ audioState })
    .where(eq(noteRecordings.id, id))
    .run();
}

/** The recordings of a note, oldest first. */
export function listNoteRecordings(noteId: string): NoteRecording[] {
  return db
    .select()
    .from(noteRecordings)
    .where(and(eq(noteRecordings.noteId, noteId), ownedWhere()))
    .orderBy(asc(noteRecordings.startedAtMs), asc(noteRecordings.id))
    .all();
}

export function getNoteRecording(id: string): NoteRecording | null {
  return (
    db
      .select()
      .from(noteRecordings)
      .where(and(eq(noteRecordings.id, id), ownedWhere()))
      .get() ?? null
  );
}

/** The local recordings with audio on this device, oldest first. */
export function listLocalRecordingsOnDevice(): NoteRecording[] {
  return db
    .select()
    .from(noteRecordings)
    .where(
      and(
        eq(noteRecordings.processing, "local"),
        eq(noteRecordings.audioState, "on_device"),
        ownedWhere(),
      ),
    )
    .orderBy(asc(noteRecordings.startedAtMs), asc(noteRecordings.id))
    .all();
}

/** The recordings of every owner whose audio is to be deleted now. */
export function listNoteRecordingsWithDueAudio(nowMs: number): NoteRecording[] {
  return db
    .select()
    .from(noteRecordings)
    .where(
      and(
        eq(noteRecordings.audioState, "on_device"),
        lte(noteRecordings.audioDeleteAfterMs, nowMs),
      ),
    )
    .all();
}

/** The audio was deleted by the retention rule. */
export function setNoteRecordingAudioDeleted(id: string): void {
  db.transaction((tx) => {
    tx.update(noteRecordings)
      .set({ audioState: "deleted" })
      .where(eq(noteRecordings.id, id))
      .run();
    failLocalTranscriptWithoutAudio(tx, id);
  });
}

/** The rows of every owner, for the repair at load. Not for display. */
export function allNoteRecordings(): NoteRecording[] {
  return db.select().from(noteRecordings).all();
}

/**
 * Deletes the rows of these notes, with their transcripts; returns the ids
 * of the recordings.
 */
export function deleteNoteRecordingsOfNotes(
  database: SyncDatabase,
  noteIds: string[],
): string[] {
  if (noteIds.length === 0) return [];
  const recordingIds = database
    .delete(noteRecordings)
    .where(inArray(noteRecordings.noteId, noteIds))
    .returning({ id: noteRecordings.id })
    .all()
    .map(({ id }) => id);
  deleteTranscriptsOfRecordings(database, recordingIds);
  return recordingIds;
}

/** At sign-in: rows made while nobody was signed in get the account. */
export function adoptNoteRecordings(
  database: SyncDatabase,
  accountId: string,
): void {
  database
    .update(noteRecordings)
    .set({ accountId })
    .where(isNull(noteRecordings.accountId))
    .run();
}

/**
 * At sign-out. A cloud recording comes back from the server; a local one has
 * no other copy, so its row and its transcript stay for its owner.
 */
export function deleteCloudNoteRecordings(database: SyncDatabase): void {
  const recordingIds = database
    .delete(noteRecordings)
    .where(eq(noteRecordings.processing, "cloud"))
    .returning({ id: noteRecordings.id })
    .all()
    .map(({ id }) => id);
  deleteTranscriptsOfRecordings(database, recordingIds);
}
