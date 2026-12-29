import { describe, expect, it } from "vite-plus/test";
import { RecordingTimeline } from "../../../src/services/note-recording/timeline";
import type { NoteTrack } from "../../../src/services/note-recording/types";

const FRAME = 480;
const loud = (count = FRAME) => new Float32Array(count).fill(0.5);

function setup(tracks: NoteTrack[] = ["mic", "system"], maxMs = 60_000) {
  const pcm = new Map<NoteTrack, Buffer>(
    tracks.map((track) => [track, Buffer.alloc(0)]),
  );
  const timeline = new RecordingTimeline(
    tracks,
    (track, bytes) =>
      pcm.set(track, Buffer.concat([pcm.get(track)!, Buffer.from(bytes)])),
    maxMs,
  );
  timeline.startSession();
  /** The parts of the finished track that are not silence, in ms. */
  const sound = (track: NoteTrack): [number, number][] => {
    const samples = new Int16Array(
      pcm
        .get(track)!
        .buffer.slice(
          pcm.get(track)!.byteOffset,
          pcm.get(track)!.byteOffset + pcm.get(track)!.length,
        ),
    );
    const parts: [number, number][] = [];
    for (let ms = 0; ms < samples.length / 16; ms++) {
      const isSound = samples[ms * 16 + 8]! > 8000;
      const last = parts.at(-1);
      if (!isSound) continue;
      if (last && last[1] === ms) last[1] = ms + 1;
      else parts.push([ms, ms + 1]);
    }
    return parts;
  };
  return { timeline, sound, length: (t: NoteTrack) => pcm.get(t)!.length };
}

/** Pushes 10 ms frames for a span of helper time, in ms. */
const push = (
  timeline: RecordingTimeline,
  track: NoteTrack,
  fromMs: number,
  toMs: number,
) => {
  for (let ms = fromMs; ms < toMs; ms += 10) {
    timeline.push(track, ms * 48, loud());
  }
};

const ticks = (timeline: RecordingTimeline, ms: number) => {
  for (let passed = 0; passed < ms; passed += 100) timeline.tick(100);
};

describe("recording timeline", () => {
  it("puts both tracks on one timeline", () => {
    const { timeline, sound } = setup();
    push(timeline, "mic", 100, 200);
    push(timeline, "system", 100, 200);
    push(timeline, "system", 300, 400);
    timeline.finish();
    expect(sound("mic")).toEqual([[100, 200]]);
    expect(sound("system")).toEqual([
      [100, 200],
      [300, 400],
    ]);
  });

  it("drops audio for a position that is already written", () => {
    const { timeline, sound } = setup(["mic"]);
    push(timeline, "mic", 0, 100);
    timeline.push("mic", 50 * 48, loud(100 * 48));
    push(timeline, "mic", 120, 130);
    timeline.finish();
    expect(sound("mic")).toEqual([[0, 150]]);
  });

  it("writes silence within 1 s when a track stops", () => {
    const { timeline } = setup();
    push(timeline, "mic", 0, 1000);
    push(timeline, "system", 0, 1000);
    for (let step = 1; step <= 50; step++) {
      timeline.tick(100);
      push(timeline, "mic", 900 + step * 100, 1000 + step * 100);
      const now = 1000 + step * 100;
      expect(timeline.positionMs("mic")).toBe(now);
      expect(now - timeline.positionMs("system")).toBeLessThan(1000);
    }
  });

  it("writes silence when all tracks stop, also before the first audio", () => {
    const { timeline } = setup();
    ticks(timeline, 3000);
    expect(timeline.positionMs("mic")).toBe(2500);
    expect(timeline.positionMs("system")).toBe(2500);
  });

  it("puts audio after a dropout at its own time", () => {
    const { timeline, sound } = setup(["mic"]);
    push(timeline, "mic", 0, 500);
    ticks(timeline, 5000);
    // The helper delivers 350 ms late.
    push(timeline, "mic", 5150, 5600);
    timeline.finish();
    expect(sound("mic")).toEqual([
      [0, 500],
      [5150, 5600],
    ]);
  });

  it("does not put device sleep on the timeline", () => {
    const { timeline, sound } = setup(["mic"]);
    push(timeline, "mic", 0, 1000);
    ticks(timeline, 100);
    timeline.tick(8 * 60 * 60 * 1000);
    // The helper's clock stopped too.
    push(timeline, "mic", 1000, 2000);
    timeline.finish();
    expect(sound("mic")).toEqual([[0, 2000]]);
  });

  it("keeps late audio after a stalled event loop", () => {
    const { timeline, sound } = setup(["mic"]);
    push(timeline, "mic", 0, 1000);
    timeline.tick(6000);
    push(timeline, "mic", 1000, 7000);
    timeline.finish();
    expect(sound("mic")).toEqual([[0, 7000]]);
  });

  it("continues at the time of a restart", () => {
    const { timeline, sound } = setup(["mic"]);
    push(timeline, "mic", 0, 1000);
    ticks(timeline, 2000);
    timeline.startSession();
    push(timeline, "mic", 100, 300);
    timeline.finish();
    expect(sound("mic")).toEqual([
      [0, 1000],
      [3100, 3300],
    ]);
  });

  it("continues without a gap after a pause", () => {
    const { timeline, sound } = setup();
    push(timeline, "mic", 0, 700);
    push(timeline, "system", 0, 1000);
    ticks(timeline, 100);
    timeline.equalize();
    expect(timeline.positionMs("mic")).toBe(1000);
    timeline.startSession();
    push(timeline, "mic", 0, 500);
    push(timeline, "system", 0, 500);
    timeline.finish();
    expect(sound("mic")).toEqual([
      [0, 700],
      [1000, 1500],
    ]);
    expect(sound("system")).toEqual([[0, 1500]]);
  });

  it("gives no audio for a recording without audio", () => {
    const { timeline, length } = setup();
    timeline.finish();
    expect(length("mic")).toBe(0);
  });

  it("is full at the maximum length", () => {
    const { timeline, length } = setup(["mic", "system"], 480);
    push(timeline, "mic", 0, 300);
    push(timeline, "system", 0, 600);
    expect(timeline.isFull()).toBe(true);
    push(timeline, "mic", 300, 900);
    timeline.finish();
    expect(length("mic")).toBe(480 * 32);
    expect(length("system")).toBe(480 * 32);
  });

  it("a new maximum counts in whole paddings, also below what is recorded", () => {
    const { timeline, length } = setup(["mic", "system"], 480);
    timeline.setMaxMs(1000);
    push(timeline, "mic", 0, 1200);
    push(timeline, "system", 0, 700);
    expect(timeline.isFull()).toBe(true);
    timeline.setMaxMs(480);
    push(timeline, "system", 700, 1200);
    expect(timeline.isFull()).toBe(true);
    timeline.finish();
    expect(length("mic")).toBe(960 * 32);
    expect(length("system")).toBe(700 * 32);
  });
});
