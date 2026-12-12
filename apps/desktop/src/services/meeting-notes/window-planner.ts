// The audio of a recording is 16 kHz mono; speech is scored per frame.
export const FRAME_SAMPLES = 512;
export const FRAME_MS = 32;
/** The frames that are scored in one call; about 3 s of audio. */
export const NOTE_VAD_BATCH_FRAMES = 100;

const SPEECH_PROBABILITY = 0.2;
// A pause of 600 ms or more ends a window.
const PAUSE_FRAMES = Math.ceil(600 / FRAME_MS);
// Audio that a window keeps before its first speech and after its last.
const PAD_FRAMES = 6;
// Less speech than this is a click or a breath, not words.
const MIN_SPEECH_FRAMES = 3;

// One decode takes about this long, so that a dictation that starts during a
// decode waits about this long at most.
const TARGET_DECODE_MS = 3000;
const MIN_CAP_MS = 10_000;
const MAX_CAP_MS = 30_000;

/** A piece of audio that is decoded in one call. Times count from frame 0. */
export interface PlannedWindow {
  startMs: number;
  endMs: number;
}

export interface WindowPlan {
  windows: PlannedWindow[];
  /** The audio that needs no more work: in a window, or without speech. */
  consumedMs: number;
}

/**
 * The longest window for a model. factor = decode time / audio time of the
 * model on this device; null = not measured yet.
 */
export function windowCapMs(factor: number | null): number {
  if (factor === null) return MIN_CAP_MS;
  return Math.min(
    MAX_CAP_MS,
    Math.max(MIN_CAP_MS, Math.round(TARGET_DECODE_MS / factor)),
  );
}

/** With the shortest window, one decode still takes longer than the target. */
export function isDecodeSlow(factor: number | null): boolean {
  return factor !== null && factor * MIN_CAP_MS > TARGET_DECODE_MS;
}

/**
 * Cuts scored audio into windows. A window ends at a pause, or at the cap.
 * Audio without speech is in no window. With final = false more audio comes
 * after the last frame: speech that has no pause yet is not consumed.
 */
export function planWindows(
  probabilities: readonly number[],
  { capMs, final }: { capMs: number; final: boolean },
): WindowPlan {
  const count = probabilities.length;
  const capFrames = Math.floor(capMs / FRAME_MS);
  const isSpeech = (frame: number) =>
    probabilities[frame]! >= SPEECH_PROBABILITY;
  const windows: PlannedWindow[] = [];
  const add = (start: number, end: number) => {
    let speechFrames = 0;
    for (let frame = start; frame < end; frame++) {
      if (isSpeech(frame)) speechFrames++;
    }
    if (speechFrames >= MIN_SPEECH_FRAMES) {
      windows.push({ startMs: start * FRAME_MS, endMs: end * FRAME_MS });
    }
  };

  let cursor = 0;
  while (cursor < count) {
    let first = cursor;
    while (first < count && !isSpeech(first)) first++;
    if (first === count) break;

    const start = Math.max(cursor, first - PAD_FRAMES);
    let lastSpeech = first;
    let end: number | null = null;
    for (let frame = first + 1; frame < count; frame++) {
      if (frame - start >= capFrames) {
        end = capCut(start, capFrames, isSpeech);
        break;
      }
      if (isSpeech(frame)) lastSpeech = frame;
      else if (frame - lastSpeech >= PAUSE_FRAMES) {
        end = lastSpeech + 1 + PAD_FRAMES;
        break;
      }
    }
    if (end === null) {
      // The pause or the cap can be in the audio that comes next.
      if (!final) return { windows, consumedMs: start * FRAME_MS };
      end = Math.min(count, lastSpeech + 1 + PAD_FRAMES);
    }
    add(start, end);
    cursor = end;
  }
  return { windows, consumedMs: count * FRAME_MS };
}

/**
 * Where a window that reached the cap ends: at the last frame without speech
 * in its second half, so that a word is not cut; without one, at the cap.
 */
function capCut(
  start: number,
  capFrames: number,
  isSpeech: (frame: number) => boolean,
): number {
  const cap = start + capFrames;
  for (let frame = cap - 1; frame >= start + capFrames / 2; frame--) {
    if (!isSpeech(frame)) return frame;
  }
  return cap;
}
