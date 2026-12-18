import { describe, expect, it } from "vitest";
import type { NoteUploadStatus } from "../../../src/services/note-recording/note-upload";
import type { CaptureStatus } from "../../../src/services/note-recording/recorder";
import { noteRecordingView } from "../../../src/services/note-recording/recording-view";

const NOTE_ID = "nt_test";
const capture = (state: CaptureStatus["state"]): CaptureStatus => ({
  state,
  error: null,
  tracks: [
    { track: "mic", level: 0.2, capturedMs: 4000 },
    { track: "system", level: 0.1, capturedMs: 3900 },
  ],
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
  partials: [{ track: "system", text: "and" }],
});

describe("note recording view", () => {
  it("shows the capture state, the time, and the latest text", () => {
    const view = noteRecordingView(
      NOTE_ID,
      "cloud",
      capture("restarting"),
      upload("open"),
    )!;
    expect(view).toMatchObject({
      phase: "restarting",
      elapsedMs: 4000,
      live: true,
      tracks: [
        { track: "mic", level: 0.2 },
        { track: "system", level: 0.1 },
      ],
      partials: [{ track: "system", text: "and" }],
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
        noteRecordingView(
          NOTE_ID,
          "cloud",
          capture("recording"),
          upload(state),
        ),
      ).toMatchObject({ phase: "recording", live: false });
    }
    expect(
      noteRecordingView(NOTE_ID, "cloud", capture("paused"), null),
    ).toMatchObject({
      phase: "paused",
      live: false,
      segments: [],
    });
  });

  it("is finishing after capture until the audio is sent", () => {
    expect(
      noteRecordingView(NOTE_ID, "cloud", null, upload("open")),
    ).toMatchObject({
      phase: "finishing",
      tracks: [],
    });
    expect(
      noteRecordingView(NOTE_ID, "cloud", capture("stopped"), upload("opening"))
        ?.phase,
    ).toBe("finishing");
    expect(
      noteRecordingView(
        NOTE_ID,
        "cloud",
        null,
        upload("waiting for the final audio"),
      ),
    ).toBeNull();
    // Nothing is sent now, for example after a sign-out.
    expect(
      noteRecordingView(NOTE_ID, "cloud", null, upload("idle")),
    ).toBeNull();
    expect(noteRecordingView(NOTE_ID, "cloud", null, null)).toBeNull();
  });

  it("says that the note cannot sync, while capture goes on", () => {
    expect(
      noteRecordingView(
        NOTE_ID,
        "cloud",
        capture("recording"),
        upload("note cannot sync"),
      ),
    ).toMatchObject({ live: false, noteCannotSync: true });
    // Nothing is sent after capture, so the window closes.
    expect(
      noteRecordingView(NOTE_ID, "cloud", null, upload("note cannot sync")),
    ).toBeNull();
    expect(
      noteRecordingView(NOTE_ID, "cloud", null, upload("waiting for the note"))
        ?.phase,
    ).toBe("finishing");
  });
});
