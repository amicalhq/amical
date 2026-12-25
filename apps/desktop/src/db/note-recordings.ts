import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lte,
  ne,
  sql,
  type SQL,
} from "drizzle-orm";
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
import type { SyncDatabase } from "./settings-sync/types";
import { visibleNotesWhere, visibleOwnerWhere } from "./user-data-account";

export type RecordingProcessing = "local" | "cloud";
export type RecordingAudioState =
  | "capturing"
  | "on_device"
  /** The server has all audio of a cloud recording; the files stay until it secures them. */
  | "sent"
  /** The server secured the audio, and the files are deleted. */
  | "uploaded"
  | "deleted"
  /** The note was deleted: everything of the recording is to be deleted. */
  | "removed";

// No other state can follow after "removed".
const notRemoved = ne(noteRecordings.audioState, "removed");
// Rows of another owner are kept on the device but never shown.
const ownedWhere = () =>
  and(visibleOwnerWhere(noteRecordings.accountId), notRemoved);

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
    .set({
      // The upload can be done first.
      audioState: sql`case when ${noteRecordings.audioState} = 'capturing' then 'on_device' else ${noteRecordings.audioState} end`,
      ...ended,
    })
    .where(and(eq(noteRecordings.id, id), notRemoved))
    .run();
}

export function setNoteRecordingAudioState(
  id: string,
  audioState: RecordingAudioState,
): void {
  db.update(noteRecordings)
    .set({ audioState })
    .where(and(eq(noteRecordings.id, id), notRemoved))
    .run();
}

/**
 * Saves a part of a cloud recording that has no live text. A longer gap from
 * the same place takes the place of the one before it. True when it is new.
 */
export function saveNoteRecordingTextGap(
  id: string,
  gap: NonNullable<NoteRecording["textGaps"]>[number],
): boolean {
  const gaps = getNoteRecording(id)?.textGaps ?? [];
  if (
    gaps.some(({ fromMs, toMs }) => fromMs === gap.fromMs && toMs >= gap.toMs)
  )
    return false;
  const others = gaps.filter(({ fromMs }) => fromMs !== gap.fromMs);
  return (
    db
      .update(noteRecordings)
      .set({ textGaps: [...others, gap] })
      .where(and(eq(noteRecordings.id, id), notRemoved))
      .run().changes > 0
  );
}

/** The server has all audio of a cloud recording; true when that is new. */
export function markNoteRecordingSent(id: string): boolean {
  return (
    db
      .update(noteRecordings)
      .set({ audioState: "sent" })
      .where(
        and(
          eq(noteRecordings.id, id),
          inArray(noteRecordings.audioState, ["capturing", "on_device"]),
        ),
      )
      .run().changes > 0
  );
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

/** Deletes rows with their transcripts; returns the ids. */
function deleteRecordingsWhere(
  database: SyncDatabase,
  where: SQL | undefined,
): string[] {
  const ids = database
    .delete(noteRecordings)
    .where(where)
    .returning({ id: noteRecordings.id })
    .all()
    .map(({ id }) => id);
  deleteTranscriptsOfRecordings(database, ids);
  return ids;
}

/**
 * With the note. The transcripts go now; the row stays, for nobody to see,
 * until the recording service has deleted the audio.
 */
export function removeRecordingsOfNote(
  database: SyncDatabase,
  noteId: string,
): void {
  const ids = database
    .update(noteRecordings)
    .set({ audioState: "removed" })
    .where(eq(noteRecordings.noteId, noteId))
    .returning({ id: noteRecordings.id })
    .all()
    .map(({ id }) => id);
  deleteTranscriptsOfRecordings(database, ids);
}

/** The recordings of every owner whose note was deleted. */
export function listRemovedNoteRecordings(): NoteRecording[] {
  return db
    .select()
    .from(noteRecordings)
    .where(eq(noteRecordings.audioState, "removed"))
    .all();
}

/** The note was deleted, and the audio of the recording too. */
export function deleteNoteRecording(id: string): void {
  db.transaction((tx) => {
    deleteRecordingsWhere(tx, eq(noteRecordings.id, id));
  });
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
  deleteRecordingsWhere(
    database,
    and(eq(noteRecordings.processing, "cloud"), notRemoved),
  );
}
