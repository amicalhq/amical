import {
  Client,
  status as grpcStatusCode,
  type ClientDuplexStream,
  type Metadata,
  type StatusObject,
} from "@grpc/grpc-js";
import { Data, Effect, Latch } from "effect";
import {
  buildCallMetadata,
  buildChannelOptions,
  channelCredentialsForEndpoint,
  channelTargetForEndpoint,
  resolveRpcPath,
} from "../../pipeline/providers/transcription/grpc-dictation-client";
import { decodeGrpcRichErrorDetails } from "../../pipeline/providers/transcription/grpc-error-details";
import type { AmicalClientInfo } from "../../utils/http-client";
import {
  GET_RECORDING_STATUS_PATH,
  STREAM_RECORDING_PATH,
} from "./gen/amical/recordings/v1/recordings";
import {
  decodeEvent,
  decodeStatusResponse,
  encodeStatusRequest,
  type RecordingStatus,
  type NoteEvent,
} from "./wire";

const NOTE_ERROR_DOMAIN = "recordings.amical.ai";
const STATUS_DEADLINE_MS = 15_000;

export interface NoteClientOptions {
  endpoint: string;
  userAgent: string;
  clientInfo: AmicalClientInfo;
}

/** How a call ended, as the retry rules need it. */
export class NoteCallEnded extends Data.TaggedError("NoteCallEnded")<{
  readonly code: number;
  readonly message: string;
  /** The server's error reason, also one that this version does not know. */
  readonly reason?: string;
}> {}

const callEnded = (status: StatusObject): NoteCallEnded =>
  new NoteCallEnded({
    code: status.code,
    message: status.details,
    reason: decodeGrpcRichErrorDetails(status.metadata, NOTE_ERROR_DOMAIN)
      .applicationCode,
  });

export type StreamSignal =
  | { readonly _tag: "Event"; readonly event: NoteEvent }
  | { readonly _tag: "Ended"; readonly end: NoteCallEnded };

const passThrough = (data: Buffer): Buffer => data;

/**
 * One connection. grpc-js shares connections between channels with the same
 * target; the local subchannel pool makes this one its own.
 */
export class NoteConnection {
  private readonly endpoint: URL;
  private readonly client: Client;

  constructor(private readonly options: NoteClientOptions) {
    this.endpoint = new URL(options.endpoint);
    this.client = new Client(
      channelTargetForEndpoint(this.endpoint),
      channelCredentialsForEndpoint(this.endpoint),
      {
        ...buildChannelOptions(options.userAgent),
        "grpc.use_local_subchannel_pool": 1,
      },
    );
  }

  openStream(token: string): NoteStreamCall {
    return new NoteStreamCall(
      // No deadline: a stream lives as long as its recording.
      this.client.makeBidiStreamRequest(
        resolveRpcPath(this.endpoint, STREAM_RECORDING_PATH),
        passThrough,
        decodeEvent,
        this.metadata(token),
      ),
    );
  }

  getRecordingStatus(
    recordingId: string,
    token: string,
  ): Effect.Effect<RecordingStatus | null, NoteCallEnded> {
    return Effect.callback((resume) => {
      const call = this.client.makeUnaryRequest(
        resolveRpcPath(this.endpoint, GET_RECORDING_STATUS_PATH),
        passThrough,
        decodeStatusResponse,
        encodeStatusRequest(recordingId),
        this.metadata(token),
        { deadline: Date.now() + STATUS_DEADLINE_MS },
        (error, response) => {
          resume(
            error
              ? Effect.fail(callEnded(error))
              : Effect.succeed(response ?? null),
          );
        },
      );
      return Effect.sync(() => call.cancel());
    });
  }

  close(): void {
    this.client.close();
  }

  private metadata(token: string): Metadata {
    return buildCallMetadata({ token, clientInfo: this.options.clientInfo });
  }
}

/**
 * One StreamRecording call. Events wait in order until the stream loop takes them;
 * at most one message is in flight to the transport, so no audio queues up.
 */
export class NoteStreamCall {
  private signals: StreamSignal[] = [];
  private readonly work = Latch.makeUnsafe();
  private writePending = false;

  constructor(private readonly stream: ClientDuplexStream<Buffer, NoteEvent>) {
    stream.on("data", (event: NoteEvent) =>
      this.signal({ _tag: "Event", event }),
    );
    stream.on("status", (status: StatusObject) =>
      this.signal({ _tag: "Ended", end: callEnded(status) }),
    );
    // "status" tells the same; an "error" event without a listener throws.
    stream.on("error", () => undefined);
  }

  get writing(): boolean {
    return this.writePending;
  }

  write(message: Buffer): void {
    this.writePending = true;
    this.stream.write(message, () => {
      this.writePending = false;
      this.work.openUnsafe();
    });
  }

  halfClose(): void {
    this.stream.end();
  }

  /** Cancels the call and drops everything that still comes from it. */
  cancel(): void {
    this.stream.removeAllListeners("data");
    this.stream.removeAllListeners("status");
    this.stream.cancel();
    this.signals = [];
  }

  takeSignals(): StreamSignal[] {
    const { signals } = this;
    this.signals = [];
    return signals;
  }

  /** Resolves when there is something to do, at the latest after maxMs. */
  waitForWork(maxMs: number): Effect.Effect<void> {
    return this.work.await.pipe(
      Effect.timeoutOption(maxMs),
      Effect.andThen(this.work.close),
      Effect.asVoid,
    );
  }

  private signal(signal: StreamSignal): void {
    this.signals.push(signal);
    this.work.openUnsafe();
  }
}

export const isUnauthenticated = (end: NoteCallEnded): boolean =>
  end.code === grpcStatusCode.UNAUTHENTICATED;
