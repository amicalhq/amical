import { spawn, ChildProcess } from "child_process";
import { app } from "electron";
import * as path from "path";
import { logger } from "../../main/logger";
import { WorkerCrashed } from "../../types/errors";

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

interface WorkerLogMessage {
  type: "log";
  level: string;
  message: string;
  args?: unknown[];
}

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
      resolve: (value: any) => void;
      reject: (error: any) => void;
    }
  >();

  private readonly workerPath: string;
  private readonly nodeBinaryPath = bundledNodeBinaryPath();

  /** @param workerFileName built worker script, e.g. "whisper-worker-fork.js" */
  constructor(workerFileName: string) {
    this.workerPath = workerScriptPath(workerFileName);
  }

  async initialize(): Promise<void> {
    if (this.worker) return;

    logger.transcription.info(`Starting worker process: ${this.workerPath}`);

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
      logger.transcription.info(`Using unpacked worker: ${actualWorkerPath}`);
    }

    // Electron's child_process.fork() throws when the RunAsNode fuse is
    // disabled (release builds), even with a custom execPath. Spawn the
    // bundled Node binary with an IPC channel, as fork() does internally.
    this.worker = spawn(this.nodeBinaryPath, [actualWorkerPath], {
      env: workerEnv,
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      cwd: app.isPackaged ? process.resourcesPath : process.cwd(),
    });

    // Read the pipes: a child blocks when a pipe nobody reads is full.
    // Native libraries print their own logs to stderr.
    this.worker.stdout?.resume();
    this.worker.stderr?.on("data", (chunk: Buffer) => {
      logger.transcription.debug(
        `[worker stderr] ${chunk.toString().trimEnd()}`,
      );
    });

    this.worker.on("message", (msg: WorkerResponse | WorkerLogMessage) => {
      // Handle IPC log messages from worker
      if ("type" in msg && msg.type === "log") {
        const logFn =
          logger.transcription[msg.level as keyof typeof logger.transcription];
        if (typeof logFn === "function") {
          logFn(`[worker] ${msg.message}`, ...(msg.args ?? []));
        }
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

    this.worker.on("error", (error) => {
      logger.transcription.error("Worker process error:", error);
      this.rejectAllPending(
        new WorkerCrashed({
          message: `Worker process error: ${error.message}`,
          cause: error,
        }),
      );
    });

    this.worker.on("exit", (code, signal) => {
      logger.transcription.info(
        `Worker process exited: code=${code}, signal=${signal}`,
      );
      this.worker = null;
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
  }

  private rejectAllPending(error: Error): void {
    for (const { reject } of this.pendingCalls.values()) {
      reject(error);
    }
    this.pendingCalls.clear();
  }

  async exec<T>(method: string, args: unknown[]): Promise<T> {
    if (!this.worker) {
      await this.initialize();
    }

    return new Promise((resolve, reject) => {
      const id = this.messageId++;
      this.pendingCalls.set(id, { resolve, reject });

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
      this.pendingCalls.clear();
    }
  }
}
