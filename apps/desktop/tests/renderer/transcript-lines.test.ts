import { describe, expect, it } from "vite-plus/test";
import {
  transcriptLines,
  type LiveText,
} from "../../src/renderer/main/pages/notes/components/transcript-lines";

const saved = (seq: number, startMs: number, text: string) => ({
  seq,
  track: "system" as const,
  startMs,
  text,
});
const show = (...args: Parameters<typeof transcriptLines>) =>
  transcriptLines(...args).map(({ text, partial }) =>
    partial ? `${text}...` : text,
  );

describe("transcript lines", () => {
  it("shows a line once while it gets finished", () => {
    const first = saved(1, 0, "Hello.");
    const speaking: LiveText = {
      segments: [],
      partials: [{ track: "system", startMs: 2000, text: "The date is" }],
    };
    const finished: LiveText = {
      segments: [
        {
          transcriptSeq: 2,
          track: "system",
          startMs: 2000,
          text: "The date is open.",
        },
      ],
      partials: [],
    };
    const second = saved(2, 2000, "The date is open.");

    expect(show([first], speaking)).toEqual(["Hello.", "The date is..."]);
    // The live text has the finished line first, or the saved text has it first.
    const steps: Parameters<typeof transcriptLines>[] = [
      [[first], finished],
      [[first, second], speaking],
      [[first, second], finished],
      [[first, second], { segments: [], partials: [] }],
    ];
    for (const step of steps) {
      expect(show(...step)).toEqual(["Hello.", "The date is open."]);
    }
  });

  it("keeps a line in its place when another person finishes first", () => {
    const live: LiveText = {
      segments: [
        { transcriptSeq: 1, track: "mic", startMs: 3000, text: "Sure." },
      ],
      partials: [{ track: "system", startMs: 1000, text: "I would like" }],
    };
    expect(show([], live)).toEqual(["I would like...", "Sure."]);
  });
});
