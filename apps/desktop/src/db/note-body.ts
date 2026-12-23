import { activeUserIdentity } from "./settings-sync/active-state";
import { getUserDataAccountId } from "./user-data-account";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "./index";
import { notes, yjsUpdates, syncItemState } from "./schema";
import { noteDocToMarkdown, updateNoteDoc } from "@amical/note-doc";
import { convertLegacyNote } from "../notes/legacy";
import {
  dropMarkdownDoc,
  isMarkdownDoc,
  markdownDocOf,
  mergeMarkdownDoc,
} from "../notes/markdown-docs";
import {
  visibleNotesWhere,
  recordNoteMutation,
  noteSyncPayload,
  preserveNoteConflict,
  findNoteSyncState,
} from "./settings-sync/notes";
import {
  editNoteDoc,
  findNoteDoc,
  isReadOnlyDoc,
} from "./settings-sync/note-docs";
import type {
  NoteBody,
  NoteDocState,
  NoteSaveOrigin,
  NoteSaveResult,
} from "../notes/types";

function updatesFor(noteId: string) {
  return db
    .select()
    .from(yjsUpdates)
    .where(eq(yjsUpdates.noteId, noteId))
    .orderBy(asc(yjsUpdates.id))
    .all()
    .map((row) => new Uint8Array(row.updateData));
}

// One synchronous transaction per note: a crash can leave either the complete
// legacy note or the complete Markdown note, never a partially migrated body.
function migrateNote(noteId: string, allowPlainTextYjs = false): void {
  db.transaction((tx) => {
    const note = tx.select().from(notes).where(eq(notes.id, noteId)).get();
    if (!note || !["legacy", "blocked"].includes(note.contentFormat)) return;
    try {
      const content = convertLegacyNote(
        updatesFor(noteId),
        note.content,
        allowPlainTextYjs,
      );
      tx.update(notes)
        .set({
          content,
          contentFormat: "markdown-v1",
          legacyContent: note.content,
          migrationError: null,
        })
        .where(eq(notes.id, noteId))
        .run();
    } catch (error) {
      tx.update(notes)
        .set({
          contentFormat: "blocked",
          legacyContent: note.content,
          migrationError:
            error instanceof Error
              ? error.message
              : "Cannot convert legacy note",
        })
        .where(eq(notes.id, noteId))
        .run();
    }
  });
}

export function migrateLegacyNotes(allowPlainTextYjs = false): void {
  const pending = db
    .select({ id: notes.id })
    .from(notes)
    .where(inArray(notes.contentFormat, ["legacy", "blocked"]))
    .all();
  for (const note of pending) migrateNote(note.id, allowPlainTextYjs);
}

export function loadNoteBody(noteId: string): NoteBody {
  if (
    !db
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.id, noteId), visibleNotesWhere()))
      .get()
  )
    return { status: "deleted", noteId };
  migrateNote(noteId);
  const note = db.select().from(notes).where(eq(notes.id, noteId)).get();
  if (!note) return { status: "deleted", noteId };
  if (note.contentFormat === "markdown-v1") {
    const doc = findNoteDoc(db, noteId);
    if (!doc && note.accountId && !findNoteSyncState(db, note)) {
      db.transaction((tx) => recordNoteMutation(tx, note));
    }
    const isReadOnly = isReadOnlyDoc(doc);
    const { docId, state } =
      doc && !isReadOnly ? doc : markdownDocOf(noteId, note.content ?? "");
    return {
      status: "ready",
      noteId,
      docId,
      state: new Uint8Array(state),
      isReadOnly,
      origin: {
        accountId: note.accountId,
        title: note.title,
        icon: note.icon,
        createdAtMs: note.createdAt.getTime(),
      },
    };
  }
  return {
    status: "blocked",
    noteId,
    reason: note.migrationError ?? "Unknown note format",
  };
}

export function saveNoteBody(
  noteId: string,
  edited: NoteDocState,
  origin?: NoteSaveOrigin,
): NoteSaveResult {
  return db.transaction((tx) => {
    const note = tx
      .select()
      .from(notes)
      .where(and(eq(notes.id, noteId), visibleNotesWhere()))
      .get();
    if (!note) {
      // Only an accepted remote tombstone can recover a pending editor
      // draft. Local deletion and ordinary delayed saves never recreate notes.
      const accountId =
        activeUserIdentity()?.scopeId ?? getUserDataAccountId(tx);
      if (
        accountId &&
        origin &&
        (origin.accountId === null || origin.accountId === accountId)
      ) {
        const sidecar = tx
          .select()
          .from(syncItemState)
          .where(
            and(
              eq(syncItemState.scopeType, "user"),
              eq(syncItemState.collection, "note"),
              eq(syncItemState.syncId, noteId),
              eq(syncItemState.scopeId, accountId),
            ),
          )
          .get();
        if (
          sidecar?.acceptedPayload === null &&
          sidecar.noteRemoteVersion !== null
        ) {
          preserveNoteConflict(
            tx,
            {
              accountId: sidecar.scopeId,
              scopeId: sidecar.scopeId,
              scopeType: "user",
            },
            {
              schemaVersion: 1,
              title: origin.title,
              icon: origin.icon,
              body: {
                format: "markdown",
                content: noteDocToMarkdown(edited.state),
              },
              createdAtMs: origin.createdAtMs,
              updatedAtMs: Date.now(),
            },
          );
          dropMarkdownDoc(noteId);
          return { status: "saved", recovered: true };
        }
      }
      return { status: "deleted" };
    }
    if (note.contentFormat !== "markdown-v1")
      throw new Error("This note needs recovery before editing");
    const noteDoc = findNoteDoc(tx, noteId);
    if (noteDoc) {
      if (isReadOnlyDoc(noteDoc)) return { status: "saved" };
      if (edited.docId === noteDoc.docId) {
        editNoteDoc(tx, note, noteDoc, edited.state);
      } else if (isMarkdownDoc(noteId, note.content, edited.docId)) {
        // The note got its document while the editor had an unsaved edit.
        const markdown = noteDocToMarkdown(edited.state);
        const state = updateNoteDoc(noteDoc.state, markdown, {});
        editNoteDoc(tx, note, noteDoc, state);
      }
      // Another document or text replaced the one of the editor, so its edit is
      // dropped.
      return { status: "saved" };
    }
    const content = note.content ?? "";
    const doc = mergeMarkdownDoc(noteId, content, edited);
    if (doc.content !== content) {
      // A remote edit can arrive while an editor has an unsaved debounce. Keep
      // that remote version as a copy before the editor saves its own body.
      if (doc.isStale && note.accountId) {
        preserveNoteConflict(
          tx,
          {
            accountId: note.accountId,
            scopeId: note.accountId,
            scopeType: "user",
          },
          noteSyncPayload(note),
        );
      }
      const updated = tx
        .update(notes)
        .set({ content: doc.content, updatedAt: new Date() })
        .where(eq(notes.id, noteId))
        .returning()
        .get()!;
      recordNoteMutation(tx, updated);
    }
    return { status: "saved" };
  });
}
