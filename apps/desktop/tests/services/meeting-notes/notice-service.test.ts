import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

  beforeEach(async () => {
    database = await createTestDatabase();
    setTestDatabase(database.db);
    noteId = (await createNote({ title: "Pricing" })).id;
    ofRecording = [];
    service = new MeetingNoticeService({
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
      { kind: "time_left" },
    ];
    expect(kinds()).toEqual(["no_system_audio"]);
    service.close(service.notices()[0]!.id);
    expect(kinds()).toEqual([]);
    // The next recording has the same problem, and says so again.
    service.recordingStarted({ recordingId: "rec_b", noteId });
    expect(kinds()).toEqual(["no_system_audio"]);
  });

  it("shows a closed notice again only when the system audio is lost again", () => {
    service.recordingStarted({ recordingId: "rec_a", noteId });
    const change = (notices: RecordingNotice[]) => {
      ofRecording = notices;
      service.update();
    };
    const both: RecordingNotice[] = [
      { kind: "system_audio_unavailable" },
      { kind: "silent_microphone" },
    ];
    change(both);
    for (const { id } of service.notices()) service.close(id);
    change(both);
    expect(kinds()).toEqual([]);
    change([]);
    change(both);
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
    // The user saw it there.
    expect(kinds()).toEqual([]);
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
