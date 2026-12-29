import {
  Metadata,
  Server,
  ServerCredentials,
  status as grpcStatus,
  type ServerDuplexStream,
  type sendUnaryData,
  type ServerUnaryCall,
} from "@grpc/grpc-js";
import { Writer } from "protobufjs";
import {
  GET_RECORDING_STATUS_PATH,
  GetRecordingStatusRequest,
  GetRecordingStatusResponse,
  STREAM_RECORDING_PATH,
  StreamRecordingEvent,
  StreamRecordingRequest,
} from "../../../src/services/note-recording/gen/amical/recordings/v1/recordings";
import type { NoteTrack } from "../../../src/services/note-recording/types";

const MIC = 1;
const SYSTEM = 2;
const wireTrack = (track: NoteTrack) => (track === "mic" ? MIC : SYSTEM);

interface AudioBatch {
  track: number;
  firstSeq: number;
  chunks: Buffer[];
  backfill: boolean;
}

interface OpenMessage {
  spec: {
    recordingId: string;
    noteId: string;
    startedAtUnixMs: number;
    tracks: number[];
  };
  encodings: number[];
  lastTranscriptSeq: number;
}

interface LiveState {
  start: number;
  next: number;
  /** The window that this stream covers from its first packet. */
  window: { index: number; chunks: Buffer[] } | null;
}

export interface FakeStream {
  open: OpenMessage;
  peer: string;
  token: string;
  openedAt: number;
  /** The client cancelled, or the connection is gone. */
  cancelled: boolean;
  halfClosed: boolean;
  batches: (Omit<AudioBatch, "chunks"> & { count: number; at: number })[];
  ends: number[];
  send: (event: Record<string, unknown>) => void;
  fail: (code: number, reason?: string, domain?: string) => void;
}

interface StreamState extends FakeStream {
  call: ServerDuplexStream<unknown, unknown>;
  finished: boolean;
  live: Map<number, LiveState>;
  expectedStart: Map<number, number>;
  backfill: Map<number, { window: number; next: number; chunks: Buffer[] }>;
  backfillBytes: number;
  timer: NodeJS.Timeout | null;
}

interface RecordingState {
  spec: OpenMessage["spec"];
  stored: Map<number, Map<number, Buffer>>;
  transcribedUntil: Map<number, number>;
  endSeq: number | null;
  secured: boolean;
  segments: Record<string, unknown>[];
}

export interface FakeNoteServerOptions {
  packetMs: number;
  windowPackets: number;
  liveCatchupMs: number;
  /** What the note's other recordings leave, in packets. */
  maxEndSeq: number;
  progressMs: number;
}

/** "accept", no answer at all, or an error status. */
export type OpenAnswer =
  | "accept"
  | "silent"
  | { code: number; reason?: string; domain?: string };

/**
 * A StreamRecording server that follows the contract and records every rule that
 * the client breaks in `violations`.
 */
export class FakeNoteServer {
  readonly streams: FakeStream[] = [];
  readonly violations: string[] = [];
  readonly statusCalls: { at: number; token: string }[] = [];
  /** Answers for the next opens; "accept" when it is empty. */
  readonly openAnswers: OpenAnswer[] = [];
  readonly statusAnswers: OpenAnswer[] = [];

  /** False: no StreamProgress. */
  progress = true;
  /** Windows (track:index) whose WindowStored is lost, and whose audio too. */
  readonly lostReceipts = new Set<string>();
  readonly lostWindows = new Set<string>();
  /** Called for each CaptureEnd; false = the server loses it. */
  onEnd: (stream: FakeStream) => boolean = () => true;
  onHalfClose: (stream: FakeStream) => void = () => undefined;
  onBatch: (stream: FakeStream, batch: AudioBatch) => void = () => undefined;

  port = 0;

  private readonly server = new Server();
  private readonly recordings = new Map<string, RecordingState>();
  private readonly packetBytes: number;

  constructor(readonly options: FakeNoteServerOptions) {
    this.packetBytes = options.packetMs * 32;
  }

  async start(): Promise<void> {
    const decode = (type: typeof StreamRecordingRequest) => (data: Buffer) =>
      type.toObject(type.decode(data), {
        longs: Number,
        defaults: true,
        arrays: true,
        bytes: Buffer,
      });
    const encode =
      (type: typeof StreamRecordingRequest) => (message: unknown) =>
        Buffer.from(type.encode(type.create(message as object)).finish());
    this.server.addService(
      {
        streamNote: {
          path: STREAM_RECORDING_PATH,
          requestStream: true,
          responseStream: true,
          requestSerialize: encode(StreamRecordingRequest),
          requestDeserialize: decode(StreamRecordingRequest),
          // A Buffer is sent as it is (for payloads of a newer version).
          responseSerialize: (message: unknown) =>
            Buffer.isBuffer(message)
              ? message
              : encode(StreamRecordingEvent)(message),
          responseDeserialize: decode(StreamRecordingEvent),
        },
        getRecordingStatus: {
          path: GET_RECORDING_STATUS_PATH,
          requestStream: false,
          responseStream: false,
          requestSerialize: encode(GetRecordingStatusRequest),
          requestDeserialize: decode(GetRecordingStatusRequest),
          responseSerialize: encode(GetRecordingStatusResponse),
          responseDeserialize: decode(GetRecordingStatusResponse),
        },
      },
      {
        streamNote: (call: ServerDuplexStream<unknown, unknown>) =>
          this.onCall(call),
        getRecordingStatus: (
          call: ServerUnaryCall<{ recordingId: string }, unknown>,
          callback: sendUnaryData<unknown>,
        ) => this.onStatusCall(call, callback),
      },
    );
    this.port = await new Promise<number>((resolve, reject) =>
      this.server.bindAsync(
        "127.0.0.1:0",
        ServerCredentials.createInsecure(),
        (error, port) => (error ? reject(error) : resolve(port)),
      ),
    );
  }

  stop(): void {
    for (const stream of this.streams as StreamState[]) this.clear(stream);
    this.server.forceShutdown();
  }

  get lastStream(): FakeStream {
    return this.streams.at(-1)!;
  }

  recording(recordingId: string): RecordingState {
    return this.recordings.get(recordingId)!;
  }

  storedWindows(recordingId: string, track: NoteTrack): number[] {
    const windows = this.recordings
      .get(recordingId)
      ?.stored.get(wireTrack(track));
    return [...(windows?.keys() ?? [])].sort((a, b) => a - b);
  }

  /** All bytes of a track that the server stored, in window order. */
  storedBytes(recordingId: string, track: NoteTrack): Buffer {
    const windows = this.recording(recordingId).stored.get(wireTrack(track))!;
    return Buffer.concat(
      this.storedWindows(recordingId, track).map((index) =>
        windows.get(index)!,
      ),
    );
  }

  setTranscribedUntil(recordingId: string, track: NoteTrack, seq: number) {
    this.recording(recordingId).transcribedUntil.set(wireTrack(track), seq);
  }

  addSegment(recordingId: string, segment: Record<string, unknown>): void {
    this.recording(recordingId).segments.push(segment);
    this.lastStream.send({ segment });
  }

  private onCall(call: ServerDuplexStream<unknown, unknown>): void {
    let stream: StreamState | null = null;
    call.on("data", (message: Record<string, unknown>) => {
      if (message.open) {
        if (stream) this.violations.push("second StreamOpen on a stream");
        else stream = this.onOpen(call, message.open as OpenMessage);
        return;
      }
      if (!stream || !this.recordings.has(stream.open.spec.recordingId)) {
        this.violations.push("message before StreamOpened");
        return;
      }
      if (stream.finished) return;
      if (message.audio) this.onAudio(stream, message.audio as AudioBatch);
      if (message.end) {
        this.onCaptureEnd(stream, (message.end as { endSeq: number }).endSeq);
      }
    });
    call.on("cancelled", () => {
      if (stream) {
        stream.cancelled = true;
        this.clear(stream);
      }
    });
    call.on("error", () => undefined);
    call.on("end", () => {
      const ended = stream;
      if (!ended || ended.finished) return;
      // A cancelled call ends too; "cancelled" comes a little later.
      setTimeout(() => {
        if (ended.finished || ended.cancelled) return;
        ended.halfClosed = true;
        this.checkComplete(ended);
        this.onHalfClose(ended);
        this.clear(ended);
        call.end();
      }, 20);
    });
  }

  private onOpen(
    call: ServerDuplexStream<unknown, unknown>,
    open: OpenMessage,
  ): StreamState {
    const stream: StreamState = {
      call,
      open,
      peer: call.getPeer(),
      token: String(call.metadata.get("authorization")[0] ?? ""),
      openedAt: performance.now(),
      cancelled: false,
      halfClosed: false,
      finished: false,
      batches: [],
      ends: [],
      live: new Map(),
      expectedStart: new Map(),
      backfill: new Map(),
      backfillBytes: 0,
      timer: null,
      send: (event) => {
        if (!stream.finished) call.write(event);
      },
      fail: (code, reason, domain) => {
        this.clear(stream);
        call.emit("error", errorStatus(code, reason, domain));
      },
    };
    this.streams.push(stream);

    const answer = this.openAnswers.shift() ?? "accept";
    if (answer === "silent") return stream;
    if (answer !== "accept") {
      stream.fail(answer.code, answer.reason, answer.domain);
      return stream;
    }

    const { recordingId } = open.spec;
    let recording = this.recordings.get(recordingId);
    if (!recording) {
      recording = {
        spec: open.spec,
        stored: new Map(open.spec.tracks.map((track) => [track, new Map()])),
        transcribedUntil: new Map(open.spec.tracks.map((track) => [track, 0])),
        endSeq: null,
        secured: false,
        segments: [],
      };
      this.recordings.set(recordingId, recording);
    } else if (JSON.stringify(recording.spec) !== JSON.stringify(open.spec)) {
      this.violations.push("a later StreamOpen has another spec");
    }
    if (JSON.stringify(open.encodings) !== "[1]") {
      this.violations.push(`encodings ${JSON.stringify(open.encodings)}`);
    }
    for (const older of this.streams as StreamState[]) {
      if (
        older !== stream &&
        !older.finished &&
        older.open.spec.recordingId === recordingId
      ) {
        this.clear(older);
        older.call.end();
      }
    }
    for (const [track, seq] of recording.transcribedUntil) {
      stream.expectedStart.set(track, seq);
    }

    stream.send({
      opened: {
        status: this.status(recording),
        liveCatchupMs: this.options.liveCatchupMs,
        maxEndSeq: this.maxEndSeq(recording),
      },
    });
    for (const segment of recording.segments) {
      if ((segment.transcriptSeq as number) > open.lastTranscriptSeq) {
        stream.send({ segment });
      }
    }
    stream.timer = setInterval(
      () => this.sendProgress(stream),
      this.options.progressMs,
    );
    return stream;
  }

  private onAudio(stream: StreamState, batch: AudioBatch): void {
    stream.batches.push({
      track: batch.track,
      firstSeq: batch.firstSeq,
      backfill: batch.backfill,
      count: batch.chunks.length,
      at: performance.now(),
    });
    const bytes = batch.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (batch.chunks.length === 0) this.violations.push("empty batch");
    const recording = this.recording(stream.open.spec.recordingId);
    if (batch.firstSeq + batch.chunks.length > this.maxEndSeq(recording)) {
      this.violations.push("audio past max_end_seq");
    }
    if (bytes > 16 * 1024) this.violations.push(`batch of ${bytes} bytes`);
    if (batch.chunks.length * this.options.packetMs > 1000) {
      this.violations.push("batch longer than 1 s");
    }
    if (batch.chunks.some((chunk) => chunk.length !== this.packetBytes)) {
      this.violations.push("chunk is not one packet");
    }
    if (!stream.open.spec.tracks.includes(batch.track)) {
      this.violations.push(`unknown track ${batch.track}`);
    }
    if (batch.backfill) this.onBackfill(stream, batch, bytes);
    else this.onLive(stream, batch);
    this.onBatch(stream, batch);
  }

  private onLive(stream: StreamState, batch: AudioBatch): void {
    const { windowPackets } = this.options;
    if (stream.ends.length > 0) {
      this.violations.push("live audio after CaptureEnd");
    }
    let live = stream.live.get(batch.track);
    if (!live) {
      const transcribed = stream.expectedStart.get(batch.track)!;
      if (batch.firstSeq < transcribed) {
        this.violations.push("live starts before transcribed_until_seq");
      }
      live = { start: batch.firstSeq, next: batch.firstSeq, window: null };
      stream.live.set(batch.track, live);
    }
    if (batch.firstSeq !== live.next) {
      this.violations.push(
        `live track ${batch.track}: ${batch.firstSeq} instead of ${live.next}`,
      );
    }
    // Time order: the track that is behind sends first.
    for (const [track, other] of stream.live) {
      if (track !== batch.track && other.next < batch.firstSeq) {
        this.violations.push(`track ${batch.track} is ahead of ${track}`);
      }
    }
    for (const chunk of batch.chunks) {
      const index = Math.floor(live.next / windowPackets);
      if (live.next % windowPackets === 0) live.window = { index, chunks: [] };
      if (live.window) {
        live.window.chunks.push(chunk);
        if (live.window.chunks.length === windowPackets) {
          this.store(stream, batch.track, index, live.window.chunks);
          this.transcribe(stream, batch.track, live, live.next + 1);
          live.window = null;
        }
      }
      live.next += 1;
    }
  }

  private onBackfill(
    stream: StreamState,
    batch: AudioBatch,
    bytes: number,
  ): void {
    const { windowPackets } = this.options;
    const recording = this.recording(stream.open.spec.recordingId);
    stream.backfillBytes += bytes;
    const index = Math.floor(batch.firstSeq / windowPackets);
    const start = index * windowPackets;
    const last = batch.firstSeq + batch.chunks.length - 1;
    if (Math.floor(last / windowPackets) !== index) {
      this.violations.push("a backfill batch is in two windows");
    }
    if (recording.stored.get(batch.track)!.has(index)) {
      // Already stored: the audio is ignored, the app skips the rest.
      stream.backfill.delete(batch.track);
      if (batch.firstSeq === start) {
        this.sendStored(stream, batch.track, index);
      }
      if (this.progress) this.sendProgress(stream);
      return;
    }
    let current = stream.backfill.get(batch.track);
    if (batch.firstSeq === start) {
      if (current && current.next < this.windowEnd(recording, current.window)) {
        this.violations.push("a backfill window was not finished");
      }
      current = { window: index, next: start, chunks: [] };
      stream.backfill.set(batch.track, current);
    }
    if (
      !current ||
      current.window !== index ||
      current.next !== batch.firstSeq
    ) {
      this.violations.push("backfill does not continue its window");
    } else {
      current.next += batch.chunks.length;
      current.chunks.push(...batch.chunks);
      const end = this.windowEnd(recording, index);
      if (current.next === end) {
        this.store(stream, batch.track, index, current.chunks);
        stream.backfill.delete(batch.track);
      } else if (current.next > end) {
        this.violations.push("backfill above the end of the window");
      }
    }
    if (this.progress) this.sendProgress(stream);
  }

  private onCaptureEnd(stream: StreamState, endSeq: number): void {
    stream.ends.push(endSeq);
    if (!this.onEnd(stream)) return;
    const recording = this.recording(stream.open.spec.recordingId);
    if (recording.endSeq !== null) {
      this.violations.push("CaptureEnd although the status has end_seq");
    }
    if (endSeq > this.maxEndSeq(recording)) {
      this.violations.push("CaptureEnd past max_end_seq");
    }
    for (const [track, live] of stream.live) {
      if (live.next !== endSeq) {
        this.violations.push(`CaptureEnd before live audio of track ${track}`);
      }
    }
    recording.endSeq ??= endSeq;
    for (const [track, live] of stream.live) {
      if (live.window && live.next === endSeq) {
        this.store(stream, track, live.window.index, live.window.chunks);
        live.window = null;
      }
    }
    stream.send({ ended: {} });
  }

  private store(
    stream: StreamState,
    track: number,
    index: number,
    chunks: Buffer[],
  ): void {
    const recording = this.recording(stream.open.spec.recordingId);
    const key = `${track}:${index}`;
    if (this.lostWindows.delete(key)) return;
    recording.stored.get(track)!.set(index, Buffer.concat(chunks));
    this.sendStored(stream, track, index);
  }

  /** transcribed_until_seq moves at least with each stored live window. */
  private transcribe(
    stream: StreamState,
    track: number,
    live: LiveState,
    until: number,
  ): void {
    const { transcribedUntil } = this.recording(stream.open.spec.recordingId);
    const current = transcribedUntil.get(track)!;
    if (live.start <= current) {
      transcribedUntil.set(track, Math.max(current, until));
    }
  }

  private sendStored(stream: StreamState, track: number, index: number): void {
    if (this.lostReceipts.delete(`${track}:${index}`)) return;
    stream.send({ windowStored: { track, windowIndex: index } });
  }

  private sendProgress(stream: StreamState): void {
    if (!this.progress) return;
    stream.send({
      progress: {
        live: [...stream.live].map(([track, { next }]) => ({
          track,
          receivedUntilSeq: next,
        })),
        backfillReceivedBytes: stream.backfillBytes,
      },
    });
  }

  private checkComplete(stream: StreamState): void {
    const recording = this.recordings.get(stream.open.spec.recordingId);
    if (recording?.endSeq == null) {
      this.violations.push("half-close before the end is saved");
      return;
    }
    const total = Math.ceil(recording.endSeq / this.options.windowPackets);
    for (const windows of recording.stored.values()) {
      if (windows.size !== total) {
        this.violations.push("half-close before every window is stored");
      }
    }
  }

  private maxEndSeq(recording: RecordingState): number {
    return recording.endSeq ?? this.options.maxEndSeq;
  }

  private windowEnd(recording: RecordingState, index: number): number {
    return Math.min(
      (index + 1) * this.options.windowPackets,
      recording.endSeq ?? Infinity,
    );
  }

  private status(recording: RecordingState): Record<string, unknown> {
    return {
      audio: { encoding: 1, packetDurationMs: this.options.packetMs },
      windowPackets: this.options.windowPackets,
      tracks: [...recording.stored].map(([track, windows]) => ({
        track,
        storedWindows: ranges([...windows.keys()]),
        transcribedUntilSeq: recording.transcribedUntil.get(track),
      })),
      ...(recording.endSeq === null ? {} : { endSeq: recording.endSeq }),
      allAudioStored: recording.secured,
    };
  }

  private onStatusCall(
    call: ServerUnaryCall<{ recordingId: string }, unknown>,
    callback: sendUnaryData<unknown>,
  ): void {
    this.statusCalls.push({
      at: performance.now(),
      token: String(call.metadata.get("authorization")[0] ?? ""),
    });
    const answer = this.statusAnswers.shift() ?? "accept";
    if (answer === "silent") return;
    if (answer !== "accept") {
      callback(errorStatus(answer.code, answer.reason, answer.domain));
      return;
    }
    const recording = this.recordings.get(call.request.recordingId);
    if (!recording) {
      callback(errorStatus(grpcStatus.NOT_FOUND));
      return;
    }
    callback(null, { status: this.status(recording) });
  }

  private clear(stream: StreamState): void {
    stream.finished = true;
    if (stream.timer) clearInterval(stream.timer);
  }
}

function ranges(indexes: number[]): { firstIndex: number; count: number }[] {
  const result: { firstIndex: number; count: number }[] = [];
  for (const index of indexes.sort((a, b) => a - b)) {
    const last = result.at(-1);
    if (last && last.firstIndex + last.count === index) last.count += 1;
    else result.push({ firstIndex: index, count: 1 });
  }
  return result;
}

function errorStatus(
  code: number,
  reason?: string,
  domain = "recordings.amical.ai",
) {
  const metadata = new Metadata();
  if (reason) {
    const errorInfo = Writer.create()
      .uint32(10)
      .string(reason)
      .uint32(18)
      .string(domain)
      .finish();
    const any = Writer.create()
      .uint32(10)
      .string("type.googleapis.com/google.rpc.ErrorInfo")
      .uint32(18)
      .bytes(errorInfo)
      .finish();
    metadata.set(
      "grpc-status-details-bin",
      Buffer.from(
        Writer.create().uint32(8).int32(code).uint32(26).bytes(any).finish(),
      ),
    );
  }
  return Object.assign(new Error(reason ?? "failed"), {
    code,
    details: reason ?? "failed",
    metadata,
  });
}
