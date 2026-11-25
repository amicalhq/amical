// 48 kHz to 16 kHz: a windowed-sinc low-pass filter, then every third sample.
const FACTOR = 3;
const HALF_TAPS = 47;
const CUTOFF = 7500 / 48000;

const FILTER = ((): Float64Array => {
  const taps = new Float64Array(2 * HALF_TAPS + 1);
  let sum = 0;
  for (let index = 0; index < taps.length; index++) {
    const offset = index - HALF_TAPS;
    const sinc =
      offset === 0
        ? 2 * CUTOFF
        : Math.sin(2 * Math.PI * CUTOFF * offset) / (Math.PI * offset);
    const phase = (2 * Math.PI * (index + 1)) / (taps.length + 1);
    const blackman = 0.42 - 0.5 * Math.cos(phase) + 0.08 * Math.cos(2 * phase);
    taps[index] = sinc * blackman;
    sum += taps[index]!;
  }
  return taps.map((tap) => tap / sum);
})();

/**
 * Streaming decimator for one contiguous 48 kHz signal. Output sample k is the
 * filtered input at sample 3k (no delay), so it needs HALF_TAPS later samples;
 * flush() gives the last ones.
 */
export class Decimator {
  // Input that later outputs still need, from HALF_TAPS before the next one.
  private pending = new Float32Array(HALF_TAPS);

  push(input: Float32Array): Float32Array {
    const samples = new Float32Array(this.pending.length + input.length);
    samples.set(this.pending);
    samples.set(input, this.pending.length);

    const count = Math.max(
      0,
      Math.ceil((samples.length - 2 * HALF_TAPS) / FACTOR),
    );
    const output = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      const start = k * FACTOR;
      let sum = 0;
      for (let tap = 0; tap < FILTER.length; tap++) {
        sum += FILTER[tap]! * samples[start + tap]!;
      }
      output[k] = sum;
    }
    this.pending = samples.slice(count * FACTOR);
    return output;
  }

  flush(): Float32Array {
    return this.push(new Float32Array(HALF_TAPS));
  }
}
