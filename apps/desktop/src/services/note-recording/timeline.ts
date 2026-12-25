import { float32ToPcmS16le } from "../../pipeline/utils/pcm-encoding";
import { Decimator } from "./decimator";
import { PCM_ALIGNMENT_MS, type NoteTrack } from "./types";

const SAMPLES_PER_MS = 48;
const SILENCE = new Float32Array(1000 * SAMPLES_PER_MS);

// A track without audio for this long gets silence, so that silence is in the
// file within 1 s of a dropout.
const DROPOUT_MS = 900;
// The silence ends this far before now. Audio that comes back is placed after
// it; the helper delivers the microphone about 350 ms late.
const DROPOUT_MARGIN_MS = 500;
// A longer step between two ticks is device sleep or a stalled event loop. The
// helper's clock stops in sleep too, and late frames carry their position.
const MAX_STEP_MS = 250;

interface Lane {
  track: NoteTrack;
  decimator: Decimator;
  /** Next 48 kHz sample of the recording timeline. */
  position: number;
  /** Active time and timeline position when the last audio came. */
  arrivedAtMs: number;
  arrivalPosition: number;
}

/**
 * Places captured audio of all tracks on one recording timeline and gives
 * contiguous 16 kHz PCM16 per track. Gaps and dropouts become silence; audio
 * for a position that is already written is dropped. Time without ticks (a
 * pause, device sleep) is not on the timeline.
 */
export class RecordingTimeline {
  private readonly lanes: Lane[];
  private maxSamples = 0;
  private activeMs = 0;
  /** Timeline position of the helper's sample index 0. */
  private base = 0;

  constructor(
    tracks: readonly NoteTrack[],
    private readonly write: (track: NoteTrack, pcm: Uint8Array) => void,
    maxMs: number,
  ) {
    this.setMaxMs(maxMs);
    this.lanes = tracks.map((track) => ({
      track,
      decimator: new Decimator(),
      position: 0,
      arrivedAtMs: 0,
      arrivalPosition: 0,
    }));
  }

  /** Also below what is recorded already: then the timeline is full. */
  setMaxMs(maxMs: number): void {
    // Rounded down, so that the padding at the capture end stays in it.
    this.maxSamples =
      Math.floor(maxMs / PCM_ALIGNMENT_MS) * PCM_ALIGNMENT_MS * SAMPLES_PER_MS;
  }

  /** The helper set its sample index 0 now (first start, restart, resume). */
  startSession(): void {
    this.base = Math.round(
      Math.max(
        ...this.lanes.map((lane) =>
          Math.max(
            lane.position,
            lane.arrivalPosition +
              (this.activeMs - lane.arrivedAtMs) * SAMPLES_PER_MS,
          ),
        ),
      ),
    );
    for (const lane of this.lanes) this.arrived(lane, this.base);
  }

  push(track: NoteTrack, sampleStartIndex: number, samples: Float32Array) {
    const lane = this.lane(track);
    const start = this.base + sampleStartIndex;
    this.silenceUntil(lane, start);
    const overlap = lane.position - start;
    if (overlap < samples.length) {
      this.append(lane, samples.subarray(overlap));
    }
    this.arrived(lane, lane.position);
  }

  /** Call this regularly with the time since the last call. */
  tick(elapsedMs: number): void {
    this.activeMs += Math.min(elapsedMs, MAX_STEP_MS);
    for (const lane of this.lanes) {
      const silentMs = this.activeMs - lane.arrivedAtMs;
      if (silentMs >= DROPOUT_MS) {
        this.silenceUntil(
          lane,
          lane.arrivalPosition +
            (silentMs - DROPOUT_MARGIN_MS) * SAMPLES_PER_MS,
        );
      }
    }
  }

  /** Ends all tracks at the same position (pause). */
  equalize(): void {
    const end = Math.max(...this.lanes.map((lane) => lane.position));
    for (const lane of this.lanes) {
      this.silenceUntil(lane, end);
      this.arrived(lane, lane.position);
    }
  }

  /** Gives the last samples of all tracks. */
  finish(): void {
    for (const lane of this.lanes) {
      this.write(lane.track, float32ToPcmS16le(lane.decimator.flush()));
    }
  }

  isFull(): boolean {
    return this.lanes.some((lane) => lane.position >= this.maxSamples);
  }

  /** The audio that still fits. */
  leftMs(): number {
    const longest = Math.max(...this.lanes.map(({ position }) => position));
    return Math.max(0, this.maxSamples - longest) / SAMPLES_PER_MS;
  }

  positionMs(track: NoteTrack): number {
    return this.lane(track).position / SAMPLES_PER_MS;
  }

  private lane(track: NoteTrack): Lane {
    return this.lanes.find((lane) => lane.track === track)!;
  }

  private arrived(lane: Lane, position: number): void {
    lane.arrivedAtMs = this.activeMs;
    lane.arrivalPosition = position;
  }

  private silenceUntil(lane: Lane, end: number): void {
    const target = Math.min(Math.round(end), this.maxSamples);
    while (lane.position < target) {
      this.append(lane, SILENCE.subarray(0, target - lane.position));
    }
  }

  private append(lane: Lane, samples: Float32Array): void {
    const accepted = samples.subarray(
      0,
      Math.max(0, this.maxSamples - lane.position),
    );
    if (accepted.length === 0) return;
    lane.position += accepted.length;
    const pcm = float32ToPcmS16le(lane.decimator.push(accepted));
    if (pcm.length > 0) this.write(lane.track, pcm);
  }
}
