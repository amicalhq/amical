import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createNote } from "../../src/db/notes";
import {
  getNoteRecording,
  insertNoteRecording,
  setNoteRecordingAudioState,
  setNoteRecordingCaptureEnded,
} from "../../src/db/note-recordings";
import { pauseSyncSession } from "../../src/db/sync";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { setTestDatabase } from "../setup";

describe("note recordings", () => {
  let database: TestDatabase;

  beforeEach(async () => {
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
  });
  afterEach(async () => {
    await database.close();
  });

  it("the end of capture keeps a state that the upload saved first", async () => {
    const { id: noteId } = await createNote({ title: "Meeting" });
    const ended = { durationMs: 1000, audioDeleteAfterMs: null, pauses: [] };
    for (const [id, upload] of [
      ["rec_a", null],
      ["rec_b", "sent"],
    ] as const) {
      insertNoteRecording({
        id,
        noteId,
        processing: "cloud",
        startedAtMs: 1,
        tracks: ["mic"],
        audioState: "capturing",
      });
      if (upload) setNoteRecordingAudioState(id, upload);
      setNoteRecordingCaptureEnded(id, ended);
    }
    expect(getNoteRecording("rec_a")).toMatchObject({
      audioState: "on_device",
      durationMs: 1000,
    });
    expect(getNoteRecording("rec_b")).toMatchObject({
      audioState: "sent",
      durationMs: 1000,
    });
  });
});
