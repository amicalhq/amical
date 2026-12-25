// @vitest-environment jsdom

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { summaryProblem } from "../../src/renderer/main/pages/notes/components/summary-problem";
import { SummaryTab } from "../../src/renderer/main/pages/notes/components/summary-tab";
import type { NoteSummaryState } from "../../src/services/meeting-notes/generation-service";
import type { NoteRecordingTranscript } from "../../src/services/meeting-notes/transcript-store";
import type { RecordingUpload } from "../../src/services/note-recording/recording-notices";

vi.mock("@/trpc/react", () => {
  const mutation = {
    useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  };
  return {
    api: {
      meetingNotes: {
        requestGeneration: mutation,
        cancel: mutation,
        retry: mutation,
        transcript: { retry: mutation },
      },
      auth: { login: mutation },
      noteRecording: { stop: mutation },
    },
  };
});
vi.mock("@tanstack/react-router", () => ({ Link: () => null }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "de" }, t: (key: string) => key }),
}));
vi.mock("../../src/renderer/main/pages/notes/components/note-editor", () => ({
  NoteEditor: () => null,
}));

const SUMMARY = "settings.notes.meeting.summary";
const NO_SUMMARY: NoteSummaryState = {
  view: null,
  generation: null,
  failed: null,
  empty: false,
  unread: false,
  producer: { ok: true, producer: "cloud" },
};

describe("a cloud summary that is not there", () => {
  afterEach(cleanup);

  const show = (state: Partial<NoteSummaryState>) =>
    render(
      React.createElement(SummaryTab, {
        noteId: "nt_a",
        recordings: [],
        uploads: {},
        summary: { ...NO_SUMMARY, ...state },
      }),
    );
  const failed = (locale: string) => ({
    id: "run_a",
    // Also a code that this version does not know shows its text.
    code: "NEW_CODE",
    text: { locale, message: "Text of the server" },
  });

  it("shows the text of the server only in the language of the app", () => {
    show({ failed: failed("de") });
    expect(screen.getByRole("alert").textContent).toContain(
      "Text of the server",
    );
    expect(screen.getByRole("button")).toBeTruthy();
    cleanup();
    show({ failed: failed("en") });
    expect(screen.getByRole("alert").textContent).toContain(
      `${SUMMARY}.failed.default`,
    );
  });

  it("recordings without text are no error, and there is nothing to try again", () => {
    show({ empty: true });
    expect(
      screen.getByText("settings.notes.meeting.transcript.noSpeech"),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the problem that the Summary tab shows", () => {
  const recording = (
    processing: "local" | "cloud",
    state: string | null,
    more: Partial<NoteRecordingTranscript["recording"]> = {},
    transcript: { outcome?: string } = {},
  ): NoteRecordingTranscript => ({
    recording: {
      id: "rec_a",
      processing,
      startedAtMs: 0,
      durationMs: 60_000,
      tracks: ["mic"],
      audioState: "on_device",
      audioDeleteAfterMs: null,
      summarizedAtMs: null,
      pauses: [],
      textGaps: [],
      ...more,
    },
    transcript:
      state === null
        ? null
        : ({ state, outcome: "ok", ...transcript } as never),
  });
  const view = {
    id: "view",
    language: "en",
    edited: false,
    readOnly: false,
    revision: 1,
  };
  const run = (waiting: boolean) => ({
    id: "run",
    trigger: "auto",
    state: "running",
    startedAtMs: 0,
    waiting,
  });
  const failed = { id: "run", code: "model_failed", text: null };
  const no = (reason: string) => ({ ok: false, reason }) as never;
  const kind = (
    item: NoteRecordingTranscript,
    summary: Partial<NoteSummaryState>,
    upload?: RecordingUpload,
  ) =>
    summaryProblem([item], upload ? { rec_a: upload } : {}, {
      ...NO_SUMMARY,
      ...summary,
    })?.kind ?? null;

  it("comes from the upload of a cloud recording, else from its run", () => {
    const cloud = recording("cloud", null);
    expect(kind(cloud, {}, "sending")).toBeNull();
    expect(kind(cloud, {}, "waiting")).toBe("waiting");
    expect(kind(cloud, { view }, "refused")).toBe("upload_refused");
    expect(kind(cloud, { view }, "sign_in")).toBe("signed_out");
    const sent = recording("cloud", null, { audioState: "sent" });
    expect(kind(sent, { generation: run(true) }, "waiting")).toBe("waiting");
    expect(kind(sent, { generation: run(false) })).toBeNull();
    expect(kind(sent, { failed })).toBe("failed");
    expect(kind(sent, { producer: no("signed_out") })).toBe("signed_out");
    // The summary is here, and complete.
    expect(kind(sent, { view, producer: no("signed_out") })).toBeNull();
    expect(kind(sent, { view, unread: true, producer: no("signed_out") })).toBe(
      "signed_out",
    );
    const offline = { textGaps: [{ fromMs: 0, toMs: 60_000 }] };
    expect(
      kind(recording("cloud", null, { audioState: "sent", ...offline }), {
        empty: true,
      }),
    ).toBe("offline");
  });

  it("comes from the models and the transcript of a local recording", () => {
    const local = (state: string | null) => recording("local", state);
    const cloudModel = no("amical_cloud_selected");
    expect(kind(local("running"), { failed })).toBeNull();
    expect(kind(local("waiting_model"), {})).toBe("no_speech_model");
    // Also after a run that failed: another try needs the model.
    expect(kind(local("final"), { failed, producer: cloudModel })).toBe(
      "amical_cloud_selected",
    );
    // Without text, there is nothing that a model could read.
    const silent = recording("local", "final", {}, { outcome: "no_speech" });
    expect(kind(silent, { producer: cloudModel })).toBeNull();
    // An old summary is complete until a new recording has text.
    expect(kind(local("final"), { view, producer: cloudModel })).toBeNull();
    expect(
      kind(local("final"), { view, unread: true, producer: cloudModel }),
    ).toBe("amical_cloud_selected");
    expect(kind(local("failed"), { view })).toBe("transcript_failed");
  });
});
