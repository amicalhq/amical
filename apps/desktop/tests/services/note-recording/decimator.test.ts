import { describe, expect, it } from "vite-plus/test";
import { Decimator } from "../../../src/services/note-recording/decimator";

const tone = (hz: number, rate: number, count: number) =>
  Float32Array.from({ length: count }, (_, index) =>
    Math.sin((2 * Math.PI * hz * index) / rate),
  );

const decimate = (input: Float32Array, chunk = input.length) => {
  const decimator = new Decimator();
  const output: number[] = [];
  for (let offset = 0; offset < input.length; offset += chunk) {
    output.push(...decimator.push(input.subarray(offset, offset + chunk)));
  }
  output.push(...decimator.flush());
  return output;
};

/** Without the edges, where the filter sees the start and the end. */
const peak = (samples: number[]) =>
  Math.max(...samples.slice(100, -100).map(Math.abs));

describe("48 kHz to 16 kHz", () => {
  it.each([300, 1000, 3400, 6000])("keeps a %d Hz tone in place", (hz) => {
    const output = decimate(tone(hz, 48000, 9600));
    const ideal = tone(hz, 16000, 3200);
    expect(output).toHaveLength(3200);
    for (let index = 100; index < 3100; index++) {
      expect(Math.abs(output[index]! - ideal[index]!)).toBeLessThan(0.02);
    }
  });

  it.each([9500, 12000, 20000])("removes a %d Hz tone", (hz) => {
    expect(peak(decimate(tone(hz, 48000, 9600)))).toBeLessThan(0.001);
  });

  it("keeps the level of a constant signal", () => {
    const output = decimate(new Float32Array(4800).fill(0.5));
    for (const sample of output.slice(50, -50)) {
      expect(sample).toBeCloseTo(0.5, 5);
    }
  });

  it.each([1, 2, 7, 480, 1000])("gives the same for chunks of %d", (chunk) => {
    const input = tone(440, 48000, 4800);
    expect(decimate(input, chunk)).toEqual(decimate(input));
  });

  it.each([0, 3, 480, 23040])("gives a third of %d samples", (count) => {
    expect(decimate(new Float32Array(count))).toHaveLength(count / 3);
  });
});
