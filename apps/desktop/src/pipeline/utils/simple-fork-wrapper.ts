import { spawn, ChildProcess } from "child_process";
import { app } from "electron";
import * as path from "path";
import type { logger } from "../../main/logger";
import {
  STDERR_BUFFER_CHARS,
  type WorkerFailure,
} from "../../main/telemetry/worker-failure";
import { WorkerCrashed } from "../../types/errors";

/** The log scope of the worker's owner, e.g. logger.pipeline. */
export type WorkerLogger = typeof logger.transcription;

/** Called when a worker fails to start or exits without being stopped. */
export type WorkerFailureHandler = (
  failure: WorkerFailure,
  log: WorkerLogger,
) => void;

const STOP_SIGNALS = new Set(["SIGTERM", "SIGINT", "SIGHUP"]);

interface WorkerMessage {
  id: number;
  method: string;
  args: any[];
}

interface WorkerResponse {
  id: number;
  result?: any;
  error?: string;
}

/** A part of the result of a call that is still running. */
interface WorkerPiece {
  id: number;
  piece: string;
}

interface WorkerLogMessage {
  type: "log";
  level: string;
  message: string;
  args?: unknown[];
}

type WorkerOutput = WorkerResponse | WorkerPiece | WorkerLogMessage;

/** Built worker script: next to main.js when packaged, .vite/build in dev. */
function workerScriptPath(fileName: string): string {
  return app.isPackaged
    ? path.join(__dirname, fileName)
    : path.join(process.cwd(), ".vite/build", fileName);
}

/** The bundled plain Node binary that runs worker scripts. */
function bundledNodeBinaryPath(): string {
  const binaryName = process.platform === "win32" ? "node.exe" : "node";

  if (app.isPackaged) {
    return path.join(process.resourcesPath, binaryName);
  }

  return path.join(
    __dirname,
    "../../node-binaries",
    `${process.platform}-${process.arch}`,
    binaryName,
  );
}

export class SimpleForkWrapper {
  private worker: ChildProcess | null = null;
  private messageId = 0;
  private pendingCalls = new Map<
    number,
    {
      method: string;
      resolve: (value: any) => void;
      reject: (error: any) => void;
      onPiece?: (piece: string) => void;
    }
  >();

  private readonly workerPath: string;
  private readonly workerName: string;
  private readonly nodeBinaryPath = bundledNodeBinaryPath();

  /** @param workerFileName built worker script, e.g. "whisper-worker-fork.js" */
  constructor(
    workerFileName: string,
    private readonly onFailure: WorkerFailureHandler,
    private readonly log: WorkerLogger,
  ) {
    this.workerPath = workerScriptPath(workerFileName);
    this.workerName = path.basename(workerFileName, "-worker-fork.js");
  }

  async initialize(): Promise<void> {
    if (this.worker) return;

    this.log.info(`Starting worker process: ${this.workerPath}`);

    // When packaged, we need to extract the worker to a temp file
    // because fork needs an actual file path, not an asar path
    let actualWorkerPath = this.workerPath;

    // Set up environment for the worker
    const workerEnv: any = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_OPTIONS: "--max-old-space-size=8192",
    };

    if (app.isPackaged && this.workerPath.includes(".asar")) {
      // For packaged app, use the unpacked worker
      actualWorkerPath = this.workerPath.replace(
        "app.asar",
        "app.asar.unpacked",
      );
      workerEnv.APP_ASAR_PATH = path.join(process.resourcesPath, "app.asar");
      this.log.info(`Using unpacked worker: ${actualWorkerPath}`);
    }

    // Electron's child_process.fork() throws when the RunAsNode fuse is
    // disabled (release builds), even with a custom execPath. Spawn the
    // bundled Node binary with an IPC channel, as fork() does internally.
    const child = spawn(this.nodeBinaryPath, [actualWorkerPath], {
      env: workerEnv,
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      cwd: app.isPackaged ? process.resourcesPath : process.cwd(),
    });
    this.worker = child;

    // For the failure report: the worker is "ready" after its first message
    // (its imports, such as the native addon, have loaded).
    const startedAt = Date.now();
    let ready = false;
    let stderr = "";
    // Set at "exit" when the exit is a failure, and reported at "close":
    // the last stderr output (the error and its cause) can come after "exit".
    let exitFailure: Pick<
      WorkerFailure,
      "inFlightCall" | "exitCode" | "signal"
    > | null = null;
    const report = (
      failure: Omit<WorkerFailure, "worker" | "uptimeMs" | "stderr">,
    ) =>
      this.onFailure(
        {
          worker: this.workerName,
          uptimeMs: Date.now() - startedAt,
          stderr,
          ...failure,
        },
        this.log,
      );
    const oldestCall = () =>
      this.pendingCalls.values().next().value?.method ?? null;

    // Read the pipes: a child blocks when a pipe nobody reads is full.
    // Native libraries print their own logs to stderr.
    child.stdout?.resume();
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      this.log.debug(`[${this.workerName} worker stderr] ${text.trimEnd()}`);
      stderr = (stderr + text).slice(-STDERR_BUFFER_CHARS);
    });

    child.on("message", (msg: WorkerOutput) => {
      ready = true;
      // Handle IPC log messages from worker
      if ("type" in msg && msg.type === "log") {
        const logFn = this.log[msg.level as keyof WorkerLogger];
        if (typeof logFn === "function") {
          logFn(
            `[${this.workerName} worker] ${msg.message}`,
            ...(msg.args ?? []),
          );
        }
        return;
      }

      if ("piece" in msg) {
        this.pendingCalls.get(msg.id)?.onPiece?.(msg.piece);
        return;
      }

      const message = msg as WorkerResponse;
      if (message.id !== undefined && this.pendingCalls.has(message.id)) {
        const { resolve, reject } = this.pendingCalls.get(message.id)!;
        this.pendingCalls.delete(message.id);

        if (message.error) {
          reject(new Error(message.error));
        } else {
          resolve(message.result);
        }
      }
    });

    // terminate() clears this.worker first. Events of a worker stopped on
    // purpose, or of an old one that a new worker replaced, are no failure
    // and must not touch the current worker's calls.
    child.on("error", (error) => {
      this.log.error(`${this.workerName} worker error:`, error);
      if (this.worker !== child) return;
      // No pid: the process did not start, and no "exit" follows. Other
      // errors (e.g. a send to a closed channel) are reported by the exit.
      if (child.pid === undefined) {
        report({
          phase: "spawn",
          inFlightCall: oldestCall(),
          exitCode: null,
          signal: null,
          errorMessage: error.message,
        });
      }
      this.rejectAllPending(
        new WorkerCrashed({
          message: `Worker process error: ${error.message}`,
          cause: error,
        }),
      );
    });

    child.on("exit", (code, signal) => {
      this.log.info(
        `${this.workerName} worker exited: code=${code}, signal=${signal}`,
      );
      if (this.worker !== child) return;
      this.worker = null;
      // A stop signal comes from outside (logout, Ctrl+C): not a failure.
      const stopped = signal !== null && STOP_SIGNALS.has(signal);
      if (
        !stopped &&
        (this.pendingCalls.size > 0 || code !== 0 || signal !== null)
      ) {
        exitFailure = { inFlightCall: oldestCall(), exitCode: code, signal };
      }
      // Only reject if there were pending calls - idle exits are handled by auto-restart in exec()
      if (this.pendingCalls.size > 0) {
        this.rejectAllPending(
          new WorkerCrashed({
            message: `Worker exited unexpectedly: code=${code}, signal=${signal}`,
            exitCode: code,
            signal,
          }),
        );
      }
    });

    // After "exit" and the end of the stdio streams and the IPC channel.
    child.on("close", () => {
      if (exitFailure) {
        report({ phase: ready ? "running" : "start", ...exitFailure });
      }
    });
  }

  private rejectAllPending(error: Error): void {
    for (const { reject } of this.pendingCalls.values()) {
      reject(error);
    }
    this.pendingCalls.clear();
  }

  async exec<T>(
    method: string,
    args: unknown[],
    onPiece?: (piece: string) => void,
  ): Promise<T> {
    if (!this.worker) {
      await this.initialize();
    }

    return new Promise((resolve, reject) => {
      const id = this.messageId++;
      this.pendingCalls.set(id, { method, resolve, reject, onPiece });

      // Send Float32Array as one base64 string, not a JSON number array:
      // about 6 ms instead of 33 ms per 30 s chunk. Advanced serialization is
      // no option: Electron's V8 writes a format the bundled Node cannot read.
      const serializedArgs = args.map((arg) => {
        if (arg instanceof Float32Array) {
          return {
            __type: "Float32Array",
            base64: Buffer.from(
              arg.buffer,
              arg.byteOffset,
              arg.byteLength,
            ).toString("base64"),
          };
        }
        return arg;
      });

      this.worker!.send({
        id,
        method,
        args: serializedArgs,
      } as WorkerMessage);
    });
  }

  async terminate(): Promise<void> {
    if (this.worker) {
      this.worker.kill();
      this.worker = null;
      this.rejectAllPending(new Error(`${this.workerName} worker was stopped`));
    }
  }
}
