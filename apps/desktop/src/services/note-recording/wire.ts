import type { Type } from "protobufjs";
import {
  buildLanguageConfig,
  enumValue,
} from "../../pipeline/providers/transcription/grpc-dictation-client";
import {
  AudioEncoding,
  GetRecordingStatusRequest,
  GetRecordingStatusResponse,
  StreamRecordingEvent,
  StreamRecordingRequest,
  Track,
} from "./gen/amical/recordings/v1/recordings";
import type { NoteSpec } from "./recording-files";
import { PCM_ALIGNMENT_MS, type NoteTrack } from "./types";

// What the server sends, in the app's terms. Payloads and tracks that this
// version does not know are left out.

export interface RecordingStatus {
  packetMs: number;
  windowPackets: number;
  tracks: {
    track: NoteTrack;
    storedWindows: { firstIndex: number; count: number }[];
    transcribedUntilSeq: number;
  }[];
  endSeq: number | null;
  allAudioStored: boolean;
}

export interface StreamOpened {
  /** Null when the server chose audio that the app cannot send. */
  status: RecordingStatus | null;
  liveCatchupMs: number;
  /** Packets per track that the recording can have. */
  maxEndSeq: number;
}

export interface StreamProgress {
  live: { track: NoteTrack; receivedUntilSeq: number }[];
  backfillReceivedBytes: number;
}

export interface TranscriptSegment {
  transcriptSeq: number;
  track: NoteTrack;
  startMs: number;
  text: string;
}

export interface TranscriptPartial {
  track: NoteTrack;
  startMs: number;
  text: string;
}

export interface NoteEvent {
  opened?: StreamOpened;
  progress?: StreamProgress;
  windowStored?: { track: NoteTrack; windowIndex: number };
  partial?: TranscriptPartial;
  segment?: TranscriptSegment;
  ended?: object;
  goAway?: object;
}

type OnWire<T> = Omit<T, "track"> & { track: number };

interface WireStatus {
  audio: { encoding: number; packetDurationMs: number } | null;
  windowPackets: number;
  tracks: OnWire<RecordingStatus["tracks"][number]>[];
  endSeq?: number;
  allAudioStored: boolean;
}

interface WireEvent {
  opened?: Omit<StreamOpened, "status"> & { status: WireStatus | null };
  progress?: {
    live: OnWire<StreamProgress["live"][number]>[];
    backfillReceivedBytes: number;
  };
  windowStored?: OnWire<NonNullable<NoteEvent["windowStored"]>>;
  partial?: OnWire<TranscriptPartial>;
  segment?: OnWire<TranscriptSegment>;
  ended?: object;
  goAway?: object;
}

const PCM_S16LE = enumValue(AudioEncoding.values, "AUDIO_ENCODING_PCM_S16LE");

const TRACK_VALUES: Record<NoteTrack, number> = {
  mic: enumValue(Track.values, "TRACK_MIC"),
  system: enumValue(Track.values, "TRACK_SYSTEM"),
};
const TRACKS = new Map(
  (Object.keys(TRACK_VALUES) as NoteTrack[]).map((track) => [
    TRACK_VALUES[track],
    track,
  ]),
);

const withTrack = <T extends { track: number }>(
  message: T | undefined,
): (Omit<T, "track"> & { track: NoteTrack }) | undefined => {
  const track = message && TRACKS.get(message.track);
  return track && { ...message, track };
};

const withTracks = <T extends { track: number }>(messages: T[]) =>
  messages.flatMap((message) => withTrack(message) ?? []);

const parseStatus = (status: WireStatus | null): RecordingStatus | null => {
  const packetMs = status?.audio?.packetDurationMs ?? 0;
  if (
    !status ||
    status.audio?.encoding !== PCM_S16LE ||
    packetMs <= 0 ||
    PCM_ALIGNMENT_MS % packetMs !== 0 ||
    status.windowPackets <= 0
  ) {
    return null;
  }
  return {
    packetMs,
    windowPackets: status.windowPackets,
    tracks: withTracks(status.tracks),
    endSeq: status.endSeq ?? null,
    allAudioStored: status.allAudioStored,
  };
};

const encode = (type: Type, message: Record<string, unknown>): Buffer =>
  Buffer.from(type.encode(type.create(message)).finish());

const decode = <T>(type: Type, data: Buffer): T =>
  type.toObject(type.decode(data), { longs: Number, defaults: true }) as T;

export const encodeOpen = (spec: NoteSpec, lastTranscriptSeq: number): Buffer =>
  encode(StreamRecordingRequest, {
    open: {
      spec: {
        recordingId: spec.recordingId,
        noteId: spec.noteId,
        startedAtUnixMs: spec.startedAtUnixMs,
        tracks: spec.tracks.map((track) => TRACK_VALUES[track]),
        language: buildLanguageConfig(spec.languages),
        vocabulary: spec.vocabulary,
      },
      encodings: [PCM_S16LE],
      lastTranscriptSeq,
    },
  });

export const encodeAudio = (batch: {
  track: NoteTrack;
  firstSeq: number;
  chunks: Uint8Array[];
  backfill: boolean;
}): Buffer =>
  encode(StreamRecordingRequest, {
    audio: { ...batch, track: TRACK_VALUES[batch.track] },
  });

export const encodeEnd = (endSeq: number): Buffer =>
  encode(StreamRecordingRequest, { end: { endSeq } });

export const decodeEvent = (data: Buffer): NoteEvent => {
  const event = decode<WireEvent>(StreamRecordingEvent, data);
  return {
    opened: event.opened && {
      ...event.opened,
      status: parseStatus(event.opened.status),
    },
    progress: event.progress && {
      ...event.progress,
      live: withTracks(event.progress.live),
    },
    windowStored: withTrack(event.windowStored),
    partial: withTrack(event.partial),
    segment: withTrack(event.segment),
    ended: event.ended,
    goAway: event.goAway,
  };
};

export const encodeStatusRequest = (recordingId: string): Buffer =>
  encode(GetRecordingStatusRequest, { recordingId });

export const decodeStatusResponse = (data: Buffer): RecordingStatus | null =>
  parseStatus(
    decode<{ status: WireStatus | null }>(GetRecordingStatusResponse, data)
      .status,
  );
