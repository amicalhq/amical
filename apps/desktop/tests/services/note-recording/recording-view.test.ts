import { describe, expect, it } from "vitest";
import type { NoteUploadStatus } from "../../../src/services/note-recording/note-upload";
import type { CaptureStatus } from "../../../src/services/note-recording/recorder";
import { noteRecordingView } from "../../../src/services/note-recording/recording-view";

const RECORDING = {
  recordingId: "rec_test",
  noteId: "nt_test",
  processing: "cloud" as const,
};
const capture = (state: CaptureStatus["state"]): CaptureStatus => ({
  state,
  error: null,
  tracks: [
    { track: "mic", level: 0.2, capturedMs: 4000 },
    { track: "system", level: 0.1, capturedMs: 3900 },
  ],
  leftMs: 60_000,
});
const upload = (state: NoteUploadStatus["state"]): NoteUploadStatus => ({
  state,
  stream: null,
  segments: Array.from({ length: 12 }, (_, index) => ({
    transcriptSeq: index + 1,
    track: "mic",
    startMs: index * 1000,
    text: `line ${index + 1}`,
  })),
  partials: [{ track: "system", startMs: 12_000, text: "and" }],
});

describe("note recording view", () => {
  it("shows the capture state, the time, and the latest text", () => {
    const view = noteRecordingView(
      RECORDING,
      capture("restarting"),
      upload("open"),
    )!;
    expect(view).toMatchObject({
      ...RECORDING,
      phase: "restarting",
      elapsedMs: 4000,
      live: true,
      tracks: [
        { track: "mic", level: 0.2 },
        { track: "system", level: 0.1 },
      ],
      partials: [{ track: "system", startMs: 12_000, text: "and" }],
    });
    expect(view.segments.map(({ text }) => text)).toEqual(
      Array.from({ length: 8 }, (_, index) => `line ${index + 5}`),
    );
  });

  it("is not live while no stream is open; capture still shows", () => {
    for (const state of [
      "idle",
      "waiting for the note",
      "waiting to open",
      "opening",
    ] as const) {
      expect(
        noteRecordingView(RECORDING, capture("recording"), upload(state)),
      ).toMatchObject({ phase: "recording", live: false });
    }
    expect(noteRecordingView(RECORDING, capture("paused"), null)).toMatchObject(
      {
        phase: "paused",
        live: false,
        segments: [],
      },
    );
  });

  it("is finishing after capture until the audio is sent", () => {
    expect(noteRecordingView(RECORDING, null, upload("open"))).toMatchObject({
      phase: "finishing",
      tracks: [],
    });
    expect(
      noteRecordingView(RECORDING, capture("stopped"), upload("opening"))
        ?.phase,
    ).toBe("finishing");
    expect(
      noteRecordingView(RECORDING, null, upload("waiting for the final audio")),
    ).toBeNull();
    // Nothing is sent now, for example after a sign-out.
    expect(noteRecordingView(RECORDING, null, upload("idle"))).toBeNull();
    expect(noteRecordingView(RECORDING, null, null)).toBeNull();
  });

  it("says that the note cannot sync, while capture goes on", () => {
    expect(
      noteRecordingView(
        RECORDING,
        capture("recording"),
        upload("note cannot sync"),
      ),
    ).toMatchObject({ live: false, noteCannotSync: true });
    // Nothing is sent after capture, so the window closes.
    expect(
      noteRecordingView(RECORDING, null, upload("note cannot sync")),
    ).toBeNull();
    expect(
      noteRecordingView(RECORDING, null, upload("waiting for the note"))?.phase,
    ).toBe("finishing");
  });
});
