import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  endGeneration,
  insertNoteGeneration,
} from "../../../src/db/note-generations";
import { writeViewRow } from "../../../src/db/note-view-rows";
import { summaryViewId } from "../../../src/db/note-views";
import { createNote } from "../../../src/db/notes";
import { MeetingNoticeService } from "../../../src/services/meeting-notes/notice-service";
import type { RecordingNotice } from "../../../src/services/note-recording/recording-notices";
import { viewTextColumns } from "../../helpers/note-docs";
import { createTestDatabase, type TestDatabase } from "../../helpers/test-db";
import { setTestDatabase } from "../../setup";

describe("meeting notices of the widget", () => {
  let database: TestDatabase;
  let service: MeetingNoticeService;
  let noteId: string;
  let ofRecording: RecordingNotice[];
  const closeCard = vi.fn();

  beforeEach(async () => {
    database = await createTestDatabase();
    setTestDatabase(database.db);
    noteId = (await createNote({ title: "Pricing" })).id;
    ofRecording = [];
    closeCard.mockClear();
    service = new MeetingNoticeService({
      closeCard,
      noteState: () => ({ notices: ofRecording, uploads: {} }),
    });
  });
  afterEach(() => database.close());

  const kinds = () => service.notices().map(({ kind }) => kind);
  const record = () => {
    service.recordingStarted({ recordingId: "rec_a", noteId });
    service.recordingEnded(noteId);
  };
  let runs = 0;
  const addRun = (trigger: "auto" | "user" = "auto") =>
    insertNoteGeneration({
      id: `run_${++runs}`,
      noteId,
      viewId: summaryViewId(noteId),
      trigger,
      producer: "cloud",
      language: "auto",
      inputs: { transcripts: [] },
      state: "running",
    }).id;
  /** The run ends; its text is the summary of the note. */
  const write = (id: string) => {
    endGeneration(id, "done", { resultContent: "Text\n" });
    writeViewRow(database.db, {
      id: summaryViewId(noteId),
      generationId: id,
      accountId: null,
      language: "auto",
      ...viewTextColumns("Text\n"),
      createdAt: 1,
    });
  };

  it("shows what is wrong with the recording until the user closes it", () => {
    service.recordingStarted({ recordingId: "rec_a", noteId });
    ofRecording = [
      { kind: "no_system_audio", supported: true },
      { kind: "time_left", leftMs: 900_000 },
    ];
    expect(kinds()).toEqual(["no_system_audio", "time_left"]);
    for (const { id } of service.notices()) service.close(id);
    expect(kinds()).toEqual([]);
    expect(closeCard).toHaveBeenCalledWith("no_system_audio");
    // The next recording has the same problem, and says so again.
    service.recordingStarted({ recordingId: "rec_b", noteId });
    expect(kinds()).toEqual(["no_system_audio", "time_left"]);
  });

  it("shows a closed problem again when it ended and comes back", () => {
    service.recordingStarted({ recordingId: "rec_a", noteId });
    const change = (notices: RecordingNotice[]) => {
      ofRecording = notices;
      service.update();
    };
    const lost: RecordingNotice[] = [{ kind: "system_audio_unavailable" }];
    change(lost);
    service.close(service.notices()[0]!.id);
    change(lost);
    expect(kinds()).toEqual([]);
    change([]);
    change(lost);
    expect(kinds()).toEqual(["system_audio_unavailable"]);
  });

  it("says nothing about a macOS version that cannot record other apps", () => {
    service.recordingStarted({ recordingId: "rec_a", noteId });
    ofRecording = [{ kind: "no_system_audio", supported: false }];
    expect(kinds()).toEqual([]);
  });

  it("has nothing for a note that the note window shows", () => {
    service.recordingStarted({ recordingId: "rec_a", noteId });
    service.noteShown(noteId);
    ofRecording = [{ kind: "silent_microphone" }];
    service.update();
    service.noteHidden(noteId);
    // The user saw it there, and did not close it.
    expect(kinds()).toEqual([]);
    expect(closeCard).not.toHaveBeenCalled();
  });

  it("tells once that the summary after a recording is ready", async () => {
    record();
    const run = addRun();
    await service.summaryChanged(noteId);
    expect(kinds()).toEqual([]);
    write(run);
    await service.summaryChanged(noteId);
    await service.summaryChanged(noteId);
    expect(service.notices()).toMatchObject([
      { kind: "summary_ready", noteId, noteTitle: "Pricing" },
    ]);
  });

  it("tells it also when the text comes later than the end of the run", async () => {
    record();
    const run = addRun();
    endGeneration(run, "done", { resultContent: "Text\n" });
    await service.summaryChanged(noteId);
    expect(kinds()).toEqual([]);
    write(run);
    await service.summaryChanged(noteId);
    expect(kinds()).toEqual(["summary_ready"]);
  });

  it("tells that the summary failed, until the user tries again", async () => {
    record();
    endGeneration(addRun(), "failed");
    await service.summaryChanged(noteId);
    await service.summaryChanged(noteId);
    expect(kinds()).toEqual(["summary_failed"]);
    addRun("user");
    await service.summaryChanged(noteId);
    expect(kinds()).toEqual([]);
  });

  it.each([
    ["the user cancelled it", () => endGeneration(addRun(), "cancelled")],
    ["there was no speech", () => endGeneration(addRun(), "empty")],
    ["the user asked for it", () => write(addRun("user"))],
    [
      "the note keeps its edited summary",
      () => endGeneration(addRun(), "done", { resultContent: "Text\n" }),
    ],
  ])("says nothing when %s", async (_name, end) => {
    record();
    end();
    await service.summaryChanged(noteId);
    expect(kinds()).toEqual([]);
  });

  it("says nothing about a summary without a recording before it", async () => {
    write(addRun());
    await service.summaryChanged(noteId);
    expect(kinds()).toEqual([]);
  });
});
