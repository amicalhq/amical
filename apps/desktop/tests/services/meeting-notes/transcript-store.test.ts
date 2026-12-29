import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { updateSettingsSection } from "../../../src/db/app-settings";
import { createNote } from "../../../src/db/notes";
import { noteRecordings, noteTranscripts } from "../../../src/db/schema";
import { pauseSyncSession } from "../../../src/db/sync";
import {
  NoteTranscriptStore,
  type NoteTranscriptChanged,
} from "../../../src/services/meeting-notes/transcript-store";
import { createTestDatabase, type TestDatabase } from "../../helpers/test-db";
import { setTestDatabase } from "../../setup";

describe("note transcript store", () => {
  let database: TestDatabase;
  let store: NoteTranscriptStore;
  let noteId: string;

  beforeEach(async () => {
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
    store = new NoteTranscriptStore();
    noteId = (await createNote({ title: "Meeting" })).id;
  });
  afterEach(async () => {
    vi.useRealTimers();
    store.close();
    await database.close();
  });

  const addRecording = (
    id: string,
    startedAtMs: number,
    accountId: string | null = null,
  ) =>
    database.db
      .insert(noteRecordings)
      .values({
        id,
        noteId,
        accountId,
        processing: "cloud",
        startedAtMs,
        tracks: ["mic", "system"],
        audioState: "on_device",
      })
      .run();
  const addTranscript = (recordingId: string, rev: number, state: string) =>
    database.db
      .insert(noteTranscripts)
      .values({
        recordingId,
        rev,
        origin: rev === 0 ? "cloud_live" : "local",
        state,
        updatedAtMs: 1,
      })
      .run();
  const shown = () =>
    store.forNote(noteId).map(({ recording, transcript }) => ({
      id: recording.id,
      rev: transcript?.rev ?? null,
      state: transcript?.state ?? null,
    }));
  const segment = (transcriptSeq: number, text = `line ${transcriptSeq}`) => ({
    transcriptSeq,
    track: "mic" as const,
    startMs: transcriptSeq * 1000,
    text,
  });

  it("shows the recordings in order, each with its best transcript", () => {
    addRecording("rec_final", 1);
    addTranscript("rec_final", 0, "running");
    addTranscript("rec_final", 1, "final");
    addTranscript("rec_final", 2, "final");
    addTranscript("rec_final", 3, "running");
    addRecording("rec_running", 2);
    addTranscript("rec_running", 0, "running");
    addTranscript("rec_running", 1, "failed");
    addTranscript("rec_running", 2, "running");
    addRecording("rec_live", 3);
    addTranscript("rec_live", 0, "running");
    addTranscript("rec_live", 1, "failed");
    addRecording("rec_waiting", 4);
    addTranscript("rec_waiting", 1, "waiting_model");
    addRecording("rec_none", 5);

    expect(shown()).toEqual([
      { id: "rec_final", rev: 2, state: "final" },
      { id: "rec_running", rev: 2, state: "running" },
      { id: "rec_live", rev: 0, state: "running" },
      { id: "rec_waiting", rev: 1, state: "waiting_model" },
      { id: "rec_none", rev: null, state: null },
    ]);
  });

  it("gives the live text in pages, and none of a recording that the user does not see", async () => {
    addRecording("rec_a", 1);
    for (const seq of [1, 2, 3]) store.writeLiveSegment("rec_a", segment(seq));
    const page = (afterSeq: number) =>
      store
        .segments("rec_a", 0, { afterSeq, limit: 2 })
        .map(({ seq, text }) => ({ seq, text }));
    expect(page(0)).toEqual([
      { seq: 1, text: "line 1" },
      { seq: 2, text: "line 2" },
    ]);
    expect(page(2)).toEqual([{ seq: 3, text: "line 3" }]);
    expect(store.lastLiveSeq("rec_a")).toBe(3);

    // Text for a recording with no row is dropped.
    store.writeLiveSegment("rec_gone", segment(1));
    expect(store.lastLiveSeq("rec_gone")).toBe(0);

    // The recording of an account that is not signed in now.
    addRecording("rec_other", 2, "bob");
    await updateSettingsSection("auth", {
      isAuthenticated: true,
      idToken: null,
      accessToken: null,
      refreshToken: null,
      expiresAt: null,
      userInfo: { sub: "bob" },
    });
    store.writeLiveSegment("rec_other", segment(1));
    expect(
      store.segments("rec_other", 0, { afterSeq: 0, limit: 2 }),
    ).toHaveLength(1);
    await updateSettingsSection("auth", {
      isAuthenticated: true,
      idToken: null,
      accessToken: null,
      refreshToken: null,
      expiresAt: null,
      userInfo: { sub: "alice" },
    });
    expect(store.segments("rec_other", 0, { afterSeq: 0, limit: 2 })).toEqual(
      [],
    );
  });

  it("tells listeners of the new transcript at once, and of more text once per second", () => {
    vi.useFakeTimers();
    addRecording("rec_a", 1);
    const changes: NoteTranscriptChanged["kind"][] = [];
    store.on("changed", (change) => {
      expect(change).toMatchObject({ noteId, recordingId: "rec_a" });
      changes.push(change.kind);
    });

    store.writeLiveSegment("rec_a", segment(1));
    expect(changes).toEqual(["state", "segments"]);
    store.writeLiveSegment("rec_a", segment(2));
    store.writeLiveSegment("rec_a", segment(3));
    expect(changes).toHaveLength(2);
    vi.advanceTimersByTime(1000);
    expect(changes).toEqual(["state", "segments", "segments"]);

    // After a second with no text, the next one is told at once.
    vi.advanceTimersByTime(1000);
    store.writeLiveSegment("rec_a", segment(4));
    expect(changes).toHaveLength(4);
  });
});
