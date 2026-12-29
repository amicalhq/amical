import { expect, it } from "vite-plus/test";
import { pillState } from "@/renderer/widget/pages/widget/components/pill-state";

const idle: Parameters<typeof pillState>[0] = {
  dictation: "idle",
  notePhase: null,
  noteStarts: false,
  hovered: false,
  canRecord: true,
};

it.each<[string, Partial<typeof idle>, ReturnType<typeof pillState>]>([
  ["nothing goes on", {}, "idle"],
  ["the pointer comes", { hovered: true }, "actions"],
  ["recording is not available", { hovered: true, canRecord: false }, "hover"],
  ["Record was clicked and the pointer left", { noteStarts: true }, "actions"],
  ["a note records", { notePhase: "recording" }, "recording"],
  ["it is paused", { notePhase: "paused" }, "recording"],
  [
    "the pointer comes to a recording",
    { notePhase: "restarting", hovered: true },
    "controls",
  ],
  [
    "a dictation during a recording",
    { notePhase: "recording", dictation: "talking", hovered: true },
    "talking",
  ],
  [
    "its text is being written",
    { notePhase: "recording", dictation: "writing" },
    "recording",
  ],
  [
    "Stop can be clicked while a text is being written",
    { notePhase: "recording", dictation: "writing", hovered: true },
    "controls",
  ],
  ["a dictation without a recording", { dictation: "writing" }, "writing"],
  ["the recording is being saved", { notePhase: "finishing" }, "finishing"],
  [
    "the next recording can start then",
    { notePhase: "finishing", hovered: true },
    "actions",
  ],
])("%s", (_name, input, expected) => {
  expect(pillState({ ...idle, ...input })).toBe(expected);
});
