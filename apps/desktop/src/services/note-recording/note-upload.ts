import { Effect, Semaphore, type Scope } from "effect";
import { logger } from "../../main/logger";
import type { NoteTranscriptStore } from "../meeting-notes/transcript-store";
import {
  isUnauthenticated,
  NoteConnection,
  type NoteCallEnded,
  type NoteClientOptions,
  type NoteStreamCall,
} from "./note-stream-client";
import type { RecordingFiles } from "./recording-files";
import type { RecordingUpload } from "./recording-notices";
import { StreamPlan, type StreamAction } from "./stream-plan";
import { PCM_BYTES_PER_MS, type NoteTrack } from "./types";
import type { UploadGate } from "./upload-gate";
import {
  encodeAudio,
  encodeEnd,
  encodeOpen,
  type NoteEvent,
  type StreamOpened,
  type TranscriptPartial,
  type TranscriptSegment,
} from "./wire";

export const NOTE_UPLOAD_TIMINGS = {
  deadMs: 10_000,
  receiptWaitMs: 10_000,
  receiptWaitMaxMs: 5 * 60_000,
  openWaitMs: 1000,
  openWaitMaxRecordingMs: 5000,
  openWaitMaxMs: 60_000,
  statusPollMs: 60_000,
  invalidRequestWaitMs: 60 * 60_000,
  // A new note is on the server before this, when there is a connection.
  noteWaitMs: 10_000,
  // After a failure in the app itself, for example a file that cannot be read.
  failureWaitMs: 60_000,
  // How often a stream looks for new captured audio.
  tickMs: 100,
};
export type NoteUploadTimings = typeof NOTE_UPLOAD_TIMINGS;

// Lines of live text in the status.
const STATUS_SEGMENTS = 50;

export interface NoteUploadAuth {
  /** The token of this user, or null when there is none now. */
  readonly token: (userId: string | null) => Effect.Effect<string | null>;
  readonly refresh: () => Effect.Effect<void>;
}

/**
 * Ends when the server has the note of a recording. onBlocked: true while the
 * note cannot reach the server, false while it is on its way.
 */
export type NoteOnServer = (
  noteId: string,
  userId: string,
  onBlocked: (blocked: boolean) => void,
) => Effect.Effect<void>;

export interface NoteUploadDeps {
  readonly client: () => NoteClientOptions;
  readonly noteOnServer: NoteOnServer;
  /** The server has all audio of the recording; called again in later runs. */
  readonly onAudioSent: (recordingId: string) => void;
  /** The most audio that the server takes of this recording, at each open. */
  readonly onMaxMs: (maxMs: number) => void;
  /** Audio that reached the server too late for live text. */
  readonly onTextGap: (gap: NonNullable<StreamPlan["textGap"]>) => void;
  /** progress() can give another answer now. */
  readonly onProgress: () => void;
  readonly auth: NoteUploadAuth;
  readonly gate: UploadGate;
  readonly timings: NoteUploadTimings;
  /** Keeps the live text, so that it is there after the upload and a restart. */
  readonly transcript: Pick<
    NoteTranscriptStore,
    "lastLiveSeq" | "writeLiveSegment"
  >;
}

/**
 * secured: the server has the final audio. deleted: the note was deleted, also
 * before the server had the recording. denied: not this user's note, or a note
 * that has its maximum of audio; the files stay, and nothing more until the user
 * changes.
 */
export type NoteUploadResult = "secured" | "deleted" | "denied";

type StreamOutcome =
  | { readonly _tag: "Secured" }
  | { readonly _tag: "Uploaded" }
  | { readonly _tag: "GoAway" }
  | { readonly _tag: "Dead"; readonly reason: string }
  | { readonly _tag: "Ended"; readonly end: NoteCallEnded };

type NoteUploadState =
  | "idle"
  | "waiting for the note"
  | "note cannot sync"
  | "waiting to open"
  | "opening"
  | "open"
  | "waiting for the final audio"
  | "invalid request"
  | "failed";

export interface NoteUploadStatus {
  state: NoteUploadState;
  stream: ReturnType<StreamPlan["snapshot"]> | null;
  segments: TranscriptSegment[];
  partials: TranscriptPartial[];
}

const now = () => performance.now();

/** Brings one recording to the server; one stream at a time. */
export class NoteUpload {
  private currentState: NoteUploadState = "idle";
  /** The server did not answer; until a stream opens. */
  private unreachable = false;
  private plan: StreamPlan | null = null;
  private liveReceivedMs = 0;
  private readonly segments = new Map<number, TranscriptSegment>();
  private readonly partials = new Map<NoteTrack, TranscriptPartial>();
  private readonly oneRun = Semaphore.makeUnsafe(1);

  constructor(
    private readonly files: RecordingFiles,
    private readonly deps: NoteUploadDeps,
  ) {}

  private get state(): NoteUploadState {
    return this.currentState;
  }

  private set state(state: NoteUploadState) {
    this.currentState = state;
    // Set after each attempt that failed.
    if (state === "waiting to open" || state === "failed") {
      this.unreachable = true;
    } else if (state === "open" || state === "waiting for the final audio") {
      this.unreachable = false;
    }
    // After the end of the run, its result says more.
    if (state !== "idle") this.deps.onProgress();
  }

  /** For the user, while the upload runs. */
  progress(): Exclude<RecordingUpload, "sign_in"> {
    if (this.state === "note cannot sync" || this.state === "invalid request")
      return "refused";
    return this.unreachable ? "waiting" : "sending";
  }

  /** Runs until nothing is left to do. Interrupt it to cancel its stream. */
  run(): Effect.Effect<NoteUploadResult> {
    const attempt = this.upload().pipe(
      Effect.catchDefect((error) =>
        Effect.gen({ self: this }, function* () {
          logger.noteRecording.error("Note upload failed", {
            recordingId: this.files.recordingId,
            error,
          });
          this.state = "failed";
          yield* Effect.sleep(this.deps.timings.failureWaitMs);
          return null;
        }),
      ),
    );
    return this.oneRun.withPermit(
      Effect.gen({ self: this }, function* () {
        while (true) {
          const result = yield* attempt;
          if (result) return result;
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.state = "idle";
          }),
        ),
      ),
    );
  }

  /** Age of the oldest captured audio that waits to be received. */
  liveWaitMs(): number {
    switch (this.state) {
      // This audio is not sent now.
      case "idle":
      case "note cannot sync":
      case "invalid request":
      case "failed":
        return 0;
    }
    const captured = this.files.spec.tracks.map((track) =>
      this.files.capturedBytes(track),
    );
    return Math.max(...captured) / PCM_BYTES_PER_MS - this.liveReceivedMs;
  }

  status(): NoteUploadStatus {
    return {
      state: this.state,
      stream: this.plan?.snapshot() ?? null,
      segments: [...this.segments.values()]
        .slice(-STATUS_SEGMENTS)
        .sort((a, b) => a.startMs - b.startMs),
      partials: [...this.partials.values()],
    };
  }

  private upload(): Effect.Effect<NoteUploadResult> {
    return Effect.gen({ self: this }, function* () {
      let secured = false;
      if (!this.files.uploaded) {
        const result = yield* this.streamUntilUploaded();
        if (result === "deleted" || result === "denied") return result;
        if (result === "uploaded") this.files.markUploaded();
        secured = result === "secured";
      }
      this.deps.onAudioSent(this.files.recordingId);
      return secured ? "secured" : yield* this.pollUntilSecured();
    });
  }

  private streamUntilUploaded(): Effect.Effect<NoteUploadResult | "uploaded"> {
    const { timings, auth } = this.deps;
    let connection: NoteConnection | null = null;
    const closeConnection = Effect.sync(() => {
      connection?.close();
      connection = null;
    });

    return Effect.gen({ self: this }, function* () {
      let openWait = timings.openWaitMs;
      let waitBeforeOpen = false;
      while (true) {
        if (waitBeforeOpen) {
          const max =
            this.files.captureEndBytes === null
              ? timings.openWaitMaxRecordingMs
              : timings.openWaitMaxMs;
          this.state = "waiting to open";
          yield* Effect.sleep(Math.min(openWait, max));
          openWait = Math.min(openWait * 2, max);
        }
        waitBeforeOpen = true;

        // The server takes a new recording only into a note that it has; also
        // after NOTE_NOT_FOUND.
        if (!this.files.negotiated) yield* this.waitForNote();
        this.state = "opening";
        const token = yield* auth.token(this.files.userId);
        if (token === null) continue;

        // New for each stream, except after a GoAway.
        connection ??= new NoteConnection(this.deps.client());
        const outcome = yield* this.runStream(connection, token, () => {
          openWait = timings.openWaitMs;
        });
        switch (outcome._tag) {
          case "Secured":
            return "secured";
          case "Uploaded":
            return "uploaded";
          case "GoAway":
            waitBeforeOpen = false;
            continue;
        }
        yield* closeConnection;
        if (outcome._tag === "Dead") {
          logger.noteRecording.warn("Note stream is dead", {
            recordingId: this.files.recordingId,
            reason: outcome.reason,
          });
          continue;
        }
        const result = yield* this.handleError(outcome.end);
        if (result) return result;
      }
    }).pipe(Effect.ensuring(closeConnection));
  }

  private waitForNote(): Effect.Effect<void> {
    const { noteId } = this.files.spec;
    const startedAt = now();
    this.state = "waiting for the note";
    return this.deps.noteOnServer(noteId, this.files.userId!, (blocked) => {
      // The sync does not say why a note is not there yet.
      if (now() - startedAt > this.deps.timings.noteWaitMs)
        this.unreachable = true;
      this.state = blocked ? "note cannot sync" : "waiting for the note";
    });
  }

  private pollUntilSecured(): Effect.Effect<NoteUploadResult> {
    const { timings, auth } = this.deps;
    return Effect.gen({ self: this }, function* () {
      while (true) {
        this.state = "waiting for the final audio";
        const token = yield* auth.token(this.files.userId);
        if (token !== null) {
          const answer = yield* Effect.acquireUseRelease(
            Effect.sync(() => new NoteConnection(this.deps.client())),
            (connection) =>
              Effect.result(
                connection.getRecordingStatus(this.files.recordingId, token),
              ),
            (connection) => Effect.sync(() => connection.close()),
          );
          if (answer._tag === "Failure") {
            const result = yield* this.handleError(answer.failure);
            if (result) return result;
          } else if (answer.success?.allAudioStored) {
            return "secured";
          }
        }
        yield* Effect.sleep(timings.statusPollMs);
      }
    });
  }

  /** A result when the recording ends here; otherwise the caller retries. */
  private handleError(
    end: NoteCallEnded,
  ): Effect.Effect<NoteUploadResult | null> {
    return Effect.gen({ self: this }, function* () {
      const details = {
        recordingId: this.files.recordingId,
        code: end.code,
        reason: end.reason,
        message: end.message,
      };
      switch (end.reason) {
        case "RECORDING_DELETED":
        case "PARENT_NOTE_DELETED":
          logger.noteRecording.info("Note was deleted", details);
          return "deleted";
        case "RECORDING_ACCESS_DENIED":
          logger.noteRecording.warn("Note recording refused", details);
          return "denied";
        case "NOTE_RECORDING_DURATION_REACHED":
          logger.noteRecording.warn("Note has its maximum of audio", details);
          this.deps.onMaxMs(0);
          return "denied";
        case "INVALID_REQUEST":
          logger.noteRecording.error("Note request is invalid", details);
          this.state = "invalid request";
          yield* Effect.sleep(this.deps.timings.invalidRequestWaitMs);
          return null;
      }
      logger.noteRecording.warn("Note call ended", details);
      if (isUnauthenticated(end)) yield* this.deps.auth.refresh();
      return null;
    });
  }

  private runStream(
    connection: NoteConnection,
    token: string,
    onOpened: () => void,
  ): Effect.Effect<StreamOutcome> {
    return this.streamLoop(connection, token, onOpened).pipe(
      Effect.scoped,
      Effect.ensuring(
        Effect.sync(() => {
          this.deps.gate.setInFlight(this.files.recordingId, 0);
          this.plan = null;
        }),
      ),
    );
  }

  private streamLoop(
    connection: NoteConnection,
    token: string,
    onOpened: () => void,
  ): Effect.Effect<StreamOutcome, never, Scope.Scope> {
    const { gate, timings } = this.deps;
    return Effect.gen({ self: this }, function* () {
      const call = yield* Effect.acquireRelease(
        Effect.sync(() => connection.openStream(token)),
        (stream) => Effect.sync(() => stream.cancel()),
      );
      // From the store: the segments of this run are not all the text.
      call.write(
        encodeOpen(
          this.files.spec,
          this.deps.transcript.lastLiveSeq(this.files.recordingId),
        ),
      );

      let lastEventAt = now();
      let plan: StreamPlan | null = null;
      while (true) {
        for (const signal of call.takeSignals()) {
          if (signal._tag === "Ended") return signal;
          const { event } = signal;
          lastEventAt = now();
          if (event.goAway) return { _tag: "GoAway" };
          if (event.opened && !plan) {
            const { status } = event.opened;
            if (status?.allAudioStored) return { _tag: "Secured" };
            if (!status) return { _tag: "Dead", reason: "unusable status" };
            plan = this.openPlan(event.opened, status);
            onOpened();
          }
          plan?.onEvent(event, lastEventAt);
          this.onText(event);
        }

        const time = now();
        if (time - lastEventAt >= timings.deadMs) {
          return { _tag: "Dead", reason: "no event" };
        }
        if (plan) {
          if (plan.isStalled(time)) {
            return { _tag: "Dead", reason: "no progress" };
          }
          if (!call.writing) {
            const action = plan.next(time, gate.room());
            if (action.kind === "halfClose") return yield* this.finish(call);
            yield* this.send(call, plan, action);
          }
          this.liveReceivedMs = plan.liveReceivedMs ?? this.liveReceivedMs;
          gate.setInFlight(this.files.recordingId, plan.backfillInFlight);
        }
        yield* call.waitForWork(timings.tickMs);
      }
    });
  }

  /** Everything is stored. However the stream ends now, no other one follows. */
  private finish(call: NoteStreamCall): Effect.Effect<StreamOutcome> {
    const { deadMs, tickMs } = this.deps.timings;
    return Effect.gen(function* () {
      call.halfClose();
      const halfClosedAt = now();
      while (now() - halfClosedAt < deadMs) {
        if (call.takeSignals().some(({ _tag }) => _tag === "Ended")) break;
        yield* call.waitForWork(tickMs);
      }
      return { _tag: "Uploaded" };
    });
  }

  private send(
    call: NoteStreamCall,
    plan: StreamPlan,
    action: Exclude<StreamAction, { kind: "halfClose" }>,
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      if (action.kind === "idle") return;
      if (action.kind === "end") {
        call.write(encodeEnd(action.endSeq));
      } else {
        const { track, firstSeq, count, backfill } = action;
        const { packetBytes } = plan;
        const pcm = yield* Effect.promise(() =>
          this.files.read(track, firstSeq * packetBytes, count * packetBytes),
        );
        const chunks = Array.from({ length: count }, (_, index) =>
          pcm.subarray(index * packetBytes, (index + 1) * packetBytes),
        );
        call.write(encodeAudio({ track, firstSeq, chunks, backfill }));
      }
      plan.sent(action, now());
    });
  }

  private openPlan(
    opened: StreamOpened,
    status: NonNullable<StreamOpened["status"]>,
  ): StreamPlan {
    this.deps.onMaxMs(opened.maxEndSeq * status.packetMs);
    this.plan = new StreamPlan(status, opened, this.files, this.deps.timings);
    if (!this.files.negotiated) {
      this.files.saveNegotiated({
        packetDurationMs: status.packetMs,
        windowPackets: status.windowPackets,
      });
    }
    if (this.plan.textGap) this.deps.onTextGap(this.plan.textGap);
    this.state = "open";
    return this.plan;
  }

  private onText(event: NoteEvent): void {
    if (event.opened) this.partials.clear();
    if (event.partial) {
      const { track, text } = event.partial;
      if (text) this.partials.set(track, event.partial);
      else this.partials.delete(track);
    }
    if (event.segment) {
      this.segments.set(event.segment.transcriptSeq, event.segment);
      this.deps.transcript.writeLiveSegment(
        this.files.recordingId,
        event.segment,
      );
      this.partials.delete(event.segment.track);
    }
  }
}
