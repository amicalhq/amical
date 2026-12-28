/**
 * The wire format of the audio-capture helper: a 32-byte little-endian header
 * per packet on stdout, then the payload. A change on either side must land
 * here and in the PacketWriter of both helpers (Swift and C#).
 *
 *   [0]  u8   version          (must be 1)
 *   [1]  u8   source           (1 = mic_raw, 2 = system, 3 = mic_processed)
 *   [2]  u8   format           (must be 1 = float32LE)
 *   [3]  u8   channels         (must be 1)
 *   [4]  u32  sampleRate       (must be 48000)
 *   [8]  u32  sequenceNum
 *   [12] u32  durationMs
 *   [16] u64  timestampMs
 *   [24] u32  payload length in bytes
 *   [28] u32  sampleStartIndex (48 kHz samples since the timeline anchor)
 */

const PACKET_HEADER_SIZE = 32;
const PACKET_VERSION = 1;
const PACKET_FORMAT_FLOAT32 = 1;

// A log line of the helper on stderr.
const TIMELINE_ANCHORED_MESSAGE = "Capture timeline anchored";
// A line of the helper on stderr when the state of the system audio changes.
const SYSTEM_AUDIO_EVENT = "system-audio-event=";

export type CapturedAudioSource = "mic_raw" | "system" | "mic_processed";

/** Whether the helper records what the computer plays; it starts with "ok". */
export type SystemAudioState =
  | "ok"
  /** An output device cannot be recorded; the others are. */
  | "partial"
  | "unavailable";

export interface AudioFrame {
  source: CapturedAudioSource;
  samples: Float32Array;
  sampleStartIndex: number;
}

export interface PacketReader {
  /**
   * Buffers the chunk and returns every whole frame it completes, in order.
   * Throws on a header that does not conform; do not use the reader after that.
   */
  readonly push: (chunk: Buffer) => AudioFrame[];
}

export const createPacketReader = (): PacketReader => {
  let pending: Buffer = Buffer.alloc(0);
  return {
    push(chunk) {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      const frames: AudioFrame[] = [];
      while (pending.length >= PACKET_HEADER_SIZE) {
        const packetSize = PACKET_HEADER_SIZE + pending.readUInt32LE(24);
        if (pending.length < packetSize) break;
        frames.push(
          decodeFrame(
            pending.subarray(0, PACKET_HEADER_SIZE),
            pending.subarray(PACKET_HEADER_SIZE, packetSize),
          ),
        );
        pending = pending.subarray(packetSize);
      }
      return frames;
    },
  };
};

const decodeFrame = (header: Buffer, payload: Buffer): AudioFrame => {
  const version = header.readUInt8(0);
  if (version !== PACKET_VERSION) {
    throw new Error(`Unsupported audio packet version: ${version}`);
  }
  const format = header.readUInt8(2);
  if (format !== PACKET_FORMAT_FLOAT32) {
    throw new Error(`Unsupported audio packet format: ${format}`);
  }
  const channels = header.readUInt8(3);
  const sampleRate = header.readUInt32LE(4);
  if (channels !== 1 || sampleRate !== 48000) {
    throw new Error(
      `Unexpected audio packet format: sampleRate=${sampleRate} channels=${channels}`,
    );
  }
  return {
    source: decodeSource(header.readUInt8(1)),
    samples: decodeSamples(payload),
    sampleStartIndex: header.readUInt32LE(28),
  };
};

const decodeSource = (sourceId: number): CapturedAudioSource => {
  switch (sourceId) {
    case 1:
      return "mic_raw";
    case 2:
      return "system";
    case 3:
      return "mic_processed";
    default:
      throw new Error(`Unsupported audio packet source: ${sourceId}`);
  }
};

// Copied, because a Float32Array view needs 4-byte alignment.
const decodeSamples = (payload: Buffer): Float32Array =>
  new Float32Array(
    payload.buffer.slice(
      payload.byteOffset,
      payload.byteOffset + payload.byteLength,
    ),
  );

/** Null when the line is something else. */
export const systemAudioStateOf = (line: string): SystemAudioState | null =>
  line.startsWith(SYSTEM_AUDIO_EVENT)
    ? JSON.parse(line.slice(SYSTEM_AUDIO_EVENT.length)).state
    : null;

/** True for the line the helper logs when it sets sample index 0. */
export const isTimelineAnchor = (line: string): boolean => {
  if (!line.includes(TIMELINE_ANCHORED_MESSAGE)) return false;
  try {
    return JSON.parse(line).message === TIMELINE_ANCHORED_MESSAGE;
  } catch {
    return false;
  }
};
