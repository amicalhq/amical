import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNote } from "../../src/db/notes";
import { noteRecordings } from "../../src/db/schema";
import { pauseSyncSession } from "../../src/db/sync";
import {
  NoteTranscriptStore,
  type MeetingNoteState,
} from "../../src/services/meeting-notes/transcript-store";
import { NoteGenerationService } from "../../src/services/meeting-notes/generation-service";
import { meetingNotesRouter } from "../../src/trpc/routers/meeting-notes";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { setTestDatabase } from "../setup";

describe("meetingNotesRouter", () => {
  let database: TestDatabase;
  let store: NoteTranscriptStore;
  let generations: NoteGenerationService;
  let noteId: string;

  beforeEach(async () => {
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
    store = new NoteTranscriptStore();
    const producer = {
      run: () => {},
      cancel: () => {},
      isRunning: () => false,
      isWaiting: () => false,
      close: () => {},
    };
    generations = new NoteGenerationService({
      transcripts: store,
      languageModelStatus: async () => "no_language_model",
      isSignedIn: () => false,
      producers: () => ({
        local: { mode: "local", ...producer },
        cloud: { mode: "cloud", ...producer },
      }),
      viewBodyChanged: () => {},
      setNoteTitleIfEmpty: () => {},
      syncNow: async () => {},
    });
    noteId = (await createNote({ title: "Meeting" })).id;
  });
  afterEach(async () => {
    store.close();
    await database.close();
  });

  const makeCaller = (noteRecordingService: EventEmitter | null = null) =>
    meetingNotesRouter.createCaller({
      services: {
        noteTranscriptStore: store,
        noteRecordingService,
        noteGenerationService: generations,
      },
    } as never);
  const addRecording = (id: string, recordingNoteId = noteId) =>
    database.db
      .insert(noteRecordings)
      .values({
        id,
        noteId: recordingNoteId,
        processing: "cloud",
        startedAtMs: 1,
        tracks: ["mic"],
        audioState: "capturing",
      })
      .run();
  const segment = (transcriptSeq: number) => ({
    transcriptSeq,
    track: "mic" as const,
    startMs: 0,
    text: `line ${transcriptSeq}`,
  });

  it("answers with the transcripts of a note and with pages of their text", async () => {
    const caller = makeCaller();
    expect(await caller.transcript.forNote({ noteId })).toEqual([]);

    addRecording("rec_a");
    for (const seq of [1, 2, 3]) store.writeLiveSegment("rec_a", segment(seq));
    expect(await caller.transcript.forNote({ noteId })).toMatchObject([
      {
        recording: { id: "rec_a", audioState: "capturing" },
        transcript: { rev: 0, state: "running", lastSeq: 3 },
      },
    ]);
    const page = await caller.transcript.segments({
      recordingId: "rec_a",
      rev: 0,
      afterSeq: 1,
      limit: 1,
    });
    expect(page.map(({ seq, text }) => ({ seq, text }))).toEqual([
      { seq: 2, text: "line 2" },
    ]);
    expect(
      await caller.transcript.segments({ recordingId: "rec_a", rev: 0 }),
    ).toHaveLength(3);
  });

  it("gives the state of a note now, then after each change of that note", async () => {
    const recording = {
      notices: [{ kind: "silent_microphone" }],
      uploads: {},
    };
    const recordingService = Object.assign(new EventEmitter(), {
      noteState: () => recording,
    });
    const other = (await createNote({ title: "Other" })).id;
    const states: MeetingNoteState[] = [];
    const subscription = (
      await makeCaller(recordingService).onNoteState({ noteId })
    ).subscribe({ next: (state) => states.push(state) });
    expect(states).toEqual([
      {
        noteId,
        recordings: [],
        recording,
        summary: generations.stateForNote(noteId),
      },
    ]);

    // A recording starts: the note becomes a meeting note.
    addRecording("rec_a");
    recordingService.emit("recording-started", {
      recordingId: "rec_a",
      noteId,
    });
    expect(states).toHaveLength(2);
    expect(states[1]!.recordings).toMatchObject([
      { recording: { id: "rec_a" }, transcript: null },
    ]);

    // Live text: the new transcript, then its text.
    store.writeLiveSegment("rec_a", segment(1));
    expect(states).toHaveLength(4);
    expect(states[3]!.recordings[0]!.transcript).toMatchObject({ lastSeq: 1 });

    // Another note changes nothing here.
    addRecording("rec_b", other);
    recordingService.emit("recording-started", {
      recordingId: "rec_b",
      noteId: other,
    });
    store.writeLiveSegment("rec_b", segment(1));
    expect(states).toHaveLength(4);

    // A change of the summary or of its runs.
    generations.emit("changed", { noteId });
    expect(states).toHaveLength(5);

    subscription.unsubscribe();
    expect(store.listenerCount("changed")).toBe(0);
    expect(generations.listenerCount("changed")).toBe(0);
    expect(recordingService.listenerCount("capture-ended")).toBe(0);
  });

  it("gives the state where the recording service does not exist", async () => {
    addRecording("rec_a");
    const states: MeetingNoteState[] = [];
    const subscription = (await makeCaller().onNoteState({ noteId })).subscribe(
      { next: (state) => states.push(state) },
    );
    expect(states[0]!.recordings).toHaveLength(1);
    subscription.unsubscribe();
  });
});
