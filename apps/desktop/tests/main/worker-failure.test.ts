import os from "node:os";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  describeWorkerFailure,
  reportWorkerFailure,
  scrubHomeDir,
  type WorkerFailure,
} from "../../src/main/telemetry/worker-failure";

const failure = (overrides: Partial<WorkerFailure>): WorkerFailure => ({
  worker: "llama",
  phase: "start",
  inFlightCall: "loadModel",
  exitCode: 1,
  signal: null,
  uptimeMs: 120,
  stderr: "",
  ...overrides,
});

describe("worker failure report", () => {
  it("replaces a Windows home folder in both slash forms, any case", () => {
    const home = "C:\\Users\\Jane";
    const text =
      "Error: The specified module could not be found.\r\n" +
      "\\\\?\\c:\\users\\jane\\AppData\\Local\\amical\\whisper.node " +
      "C:/Users/Jane/models/a.bin";

    const scrubbed = scrubHomeDir(text, home, true);

    expect(scrubbed).not.toMatch(/jane/i);
    expect(scrubbed).toContain(
      "\\\\?\\~\\AppData\\Local\\amical\\whisper.node",
    );
    expect(scrubbed).toContain("~/models/a.bin");
  });

  it("names the cause of a failed addon load and groups by it", () => {
    const stderr =
      `${os.homedir()}/llama-wrapper/dist/loader.js:56\n` +
      "    throw new Error(`Unable to load llama.node`);\n" +
      "    ^\n\n" +
      `Error: Unable to load llama.node for win32-x64. Attempted: ${os.homedir()}/a/llama.node\n` +
      "    at loadBinding (loader.js:56:11) {\n" +
      "  [cause]: Error: The specified module could not be found.\n" +
      `${os.homedir()}/a/llama.node\n` +
      "  code: 'ERR_DLOPEN_FAILED'\n";

    const { error, properties } = describeWorkerFailure(failure({ stderr }));

    expect(error.name).toBe("LocalWorkerFailed");
    expect(error.message).toBe(
      "llama worker failed (start): Error: The specified module could not be found.",
    );
    expect(properties.$exception_fingerprint).toBe(
      "local_worker:llama:start:Error: The specified module could not be found.",
    );
    expect(properties.stderr_tail).not.toContain(os.homedir());
    expect(properties.stderr_tail).toContain("~/a/llama.node");
  });

  it("names a Windows crash status when stderr has no error line", () => {
    const { error, properties } = describeWorkerFailure(
      failure({
        worker: "whisper",
        phase: "running",
        inFlightCall: "transcribeAudio",
        exitCode: 3221225501,
        stderr: "x".repeat(5000),
      }),
    );

    expect(error.message).toBe(
      "whisper worker failed (running): STATUS_ILLEGAL_INSTRUCTION",
    );
    expect(properties.exit_reason).toBe("STATUS_ILLEGAL_INSTRUCTION");
    expect(String(properties.stderr_tail).length).toBe(4000);
  });

  it("captures once per cause, with the cause as its rate-limit context", () => {
    const telemetry = { captureExceptionOnce: vi.fn() };
    const cause = "local_worker:llama:start:STATUS_ACCESS_VIOLATION";

    reportWorkerFailure(telemetry, failure({ exitCode: 3221225477 }), {
      error: vi.fn(),
    });

    expect(telemetry.captureExceptionOnce).toHaveBeenCalledExactlyOnceWith(
      cause,
      expect.objectContaining({ name: "LocalWorkerFailed" }),
      expect.objectContaining({
        $exception_fingerprint: cause,
        error_context: cause,
      }),
    );
  });

  it("ignores a cause that is not an error", () => {
    const { error } = describeWorkerFailure(
      failure({
        stderr:
          "Error: Unable to load llama.node\n" +
          "  [cause]: {\n" +
          "    code: 'E_FOO'\n" +
          "  }\n",
      }),
    );

    expect(error.message).toBe(
      "llama worker failed (start): Error: Unable to load llama.node",
    );
  });
});
