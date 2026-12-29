import { describe, expect, it } from "vite-plus/test";
import {
  FRAME_MS,
  planWindows,
  windowCapMs,
} from "../../../src/services/meeting-notes/window-planner";

/** [speech, ms] parts in order, as one probability per frame. */
const audio = (...parts: [speech: boolean, ms: number][]) =>
  parts.flatMap(([speech, ms]) =>
    Array.from({ length: Math.round(ms / FRAME_MS) }, () =>
      speech ? 0.9 : 0.01,
    ),
  );
const SPEECH = true;
const QUIET = false;
const PAD_MS = 6 * FRAME_MS;

describe("note window planner", () => {
  it("ends a window at a pause, and keeps a shorter gap in the window", () => {
    const plan = planWindows(
      audio(
        [SPEECH, 1920],
        [QUIET, 320],
        [SPEECH, 1920],
        [QUIET, 960],
        [SPEECH, 1920],
        [QUIET, 960],
      ),
      { capMs: 30_000, final: true },
    );
    expect(plan.windows).toEqual([
      { startMs: 0, endMs: 4160 + PAD_MS },
      { startMs: 5120 - PAD_MS, endMs: 7040 + PAD_MS },
    ]);
    expect(plan.consumedMs).toBe(8000);
  });

  it("ends a window at the cap when the speech has no pause", () => {
    const plan = planWindows(audio([SPEECH, 25_600]), {
      capMs: 9984,
      final: true,
    });
    expect(plan.windows).toEqual([
      { startMs: 0, endMs: 9984 },
      { startMs: 9984, endMs: 19_968 },
      { startMs: 19_968, endMs: 25_600 },
    ]);
  });

  it("cuts at a short gap near the cap, not in a word", () => {
    const plan = planWindows(
      audio([SPEECH, 8000], [QUIET, 320], [SPEECH, 8000]),
      { capMs: 9984, final: true },
    );
    expect(plan.windows[0]).toEqual({ startMs: 0, endMs: 8320 - FRAME_MS });
  });

  it("makes no window of silence, or of a click", () => {
    expect(
      planWindows(audio([QUIET, 60_000]), { capMs: 10_000, final: false }),
    ).toEqual({ windows: [], consumedMs: 60_000 });
    expect(
      planWindows(audio([QUIET, 960], [SPEECH, 64], [QUIET, 960]), {
        capMs: 10_000,
        final: true,
      }).windows,
    ).toEqual([]);
  });

  it("leaves speech without a pause for the audio that comes next", () => {
    const probabilities = audio(
      [SPEECH, 1920],
      [QUIET, 1920],
      [SPEECH, 960],
      [QUIET, 320],
    );
    const open = planWindows(probabilities, { capMs: 30_000, final: false });
    expect(open.windows).toEqual([{ startMs: 0, endMs: 1920 + PAD_MS }]);
    expect(open.consumedMs).toBe(3840 - PAD_MS);

    const closed = planWindows(probabilities, { capMs: 30_000, final: true });
    expect(closed.windows[1]).toEqual({
      startMs: 3840 - PAD_MS,
      endMs: 4800 + PAD_MS,
    });
    expect(closed.consumedMs).toBe(5120);
  });

  it("takes the cap from the speed of the model", () => {
    // Not measured yet.
    expect(windowCapMs(null)).toBe(10_000);
    // 30 s of audio decode in 0.3 s: the longest window.
    expect(windowCapMs(0.01)).toBe(30_000);
    // 20 s of audio decode in 3 s.
    expect(windowCapMs(0.15)).toBe(20_000);
    // Slower than 3 s for 10 s of audio: the shortest window stays.
    expect(windowCapMs(0.5)).toBe(10_000);
  });
});
