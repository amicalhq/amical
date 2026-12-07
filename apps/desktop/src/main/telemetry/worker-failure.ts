import os from "node:os";
import type { TelemetryService } from "../../services/telemetry-service";
import type { logger } from "../logger";

/** Windows exit statuses of a process that a native addon crashed. */
const WINDOWS_EXIT_STATUS: Record<number, string> = {
  0xc0000005: "STATUS_ACCESS_VIOLATION",
  0xc0000017: "STATUS_NO_MEMORY",
  0xc000001d: "STATUS_ILLEGAL_INSTRUCTION",
  0xc00000fd: "STATUS_STACK_OVERFLOW",
  0xc0000135: "STATUS_DLL_NOT_FOUND",
  0xc0000139: "STATUS_ENTRYPOINT_NOT_FOUND",
  0xc0000142: "STATUS_DLL_INIT_FAILED",
  0xc000013a: "STATUS_CONTROL_C_EXIT",
  0xc0000374: "STATUS_HEAP_CORRUPTION",
  0xc0000409: "STATUS_STACK_BUFFER_OVERRUN",
  0x40010004: "DBG_TERMINATE_PROCESS",
};

/** How much stderr a worker wrapper keeps: enough for an error and its
 * stack. The reported tail is shorter. */
export const STDERR_BUFFER_CHARS = 8000;
const STDERR_TAIL_CHARS = 4000;
const REASON_CHARS = 200;

export interface WorkerFailure {
  worker: string;
  /** spawn: the process did not start; start: it exited before its first
   * message (e.g. a native addon failed to load); running: after that. */
  phase: "spawn" | "start" | "running";
  /** The oldest call in flight, e.g. initializeModel or generate. */
  inFlightCall: string | null;
  exitCode: number | null;
  signal: string | null;
  uptimeMs: number;
  /** The worker's recent stderr output, not scrubbed yet. */
  stderr: string;
  errorMessage?: string;
}

/** Replace the home folder with ~, in both slash forms. */
export function scrubHomeDir(
  text: string,
  home = os.homedir(),
  ignoreCase = process.platform === "win32",
): string {
  if (!home) {
    return text;
  }
  let result = text;
  for (const form of new Set([home, home.replace(/\\/g, "/")])) {
    const pattern = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    result = result.replace(new RegExp(pattern, ignoreCase ? "gi" : "g"), "~");
  }
  return result;
}

/**
 * The error line of the stderr output, with paths replaced, so that the
 * same cause gives the same text. A "[cause]:" line wins: for a failed
 * native addon load it names the real problem (for example a missing DLL).
 */
function errorLine(stderr: string): string | null {
  const isError = (line: string) =>
    /^[A-Za-z]*Error\b[^:]*:/.test(line) || line.includes("GGML_ASSERT");
  const lines = stderr.split(/\r?\n/).map((line) => line.trim());
  const cause = lines
    .filter((line) => line.startsWith("[cause]:"))
    .map((line) => line.slice("[cause]:".length).trim())
    .find(isError);
  const line = cause ?? lines.find(isError);
  if (!line) {
    return null;
  }
  return line
    .replace(/(?:\\\\\?\\)?(?:~|[A-Za-z]:)?[\\/][^\s'"`,)]+/g, "<path>")
    .slice(0, REASON_CHARS);
}

/** The exception to capture and its properties. */
export function describeWorkerFailure(failure: WorkerFailure): {
  error: Error;
  properties: Record<string, unknown>;
} {
  // Scrub before cutting, so the cut cannot split the home folder path.
  const stderr = scrubHomeDir(failure.stderr);
  const stderrTail = stderr.slice(-STDERR_TAIL_CHARS).trim();
  const exitReason =
    failure.exitCode === null
      ? null
      : (WINDOWS_EXIT_STATUS[failure.exitCode >>> 0] ?? null);
  const errorMessage = failure.errorMessage
    ? scrubHomeDir(failure.errorMessage)
    : undefined;
  const reason =
    errorLine(stderr) ??
    exitReason ??
    errorMessage ??
    (failure.signal
      ? `signal ${failure.signal}`
      : `exit code ${failure.exitCode}`);

  const error = new Error(
    `${failure.worker} worker failed (${failure.phase}): ${reason}`,
  );
  error.name = "LocalWorkerFailed";
  return {
    error,
    properties: {
      source: "local_worker",
      // One issue per cause: the stack (the report site) is the same for all.
      $exception_fingerprint: `local_worker:${failure.worker}:${failure.phase}:${reason}`,
      worker: failure.worker,
      stage: failure.phase,
      in_flight_call: failure.inFlightCall,
      exit_code: failure.exitCode,
      exit_reason: exitReason,
      signal: failure.signal,
      uptime_ms: failure.uptimeMs,
      stderr_tail: stderrTail || undefined,
      error_message: errorMessage,
    },
  };
}

/** Log a worker failure; capture it once per cause and app run. */
export function reportWorkerFailure(
  telemetry: Pick<TelemetryService, "captureExceptionOnce">,
  failure: WorkerFailure,
  log: Pick<typeof logger.transcription, "error">,
): void {
  const { error, properties } = describeWorkerFailure(failure);
  log.error("Local model worker failed", {
    message: error.message,
    ...properties,
  });
  const cause = String(properties.$exception_fingerprint);
  // error_context gives each cause its own rate-limit bucket: all failures
  // come from this one report site.
  telemetry.captureExceptionOnce(cause, error, {
    ...properties,
    error_context: cause,
  });
}
