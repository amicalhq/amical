import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { logger } from "../../main/logger";
import { assertAudioCaptureBinaryExists } from "./capture-binary";
import { errorMessage, type SystemAudio } from "./types";

// The first time, macOS asks the user, and the check ends after the answer.
const PROBE_TIMEOUT_MS = 60_000;
/** The exit code of the helper on a macOS version without system audio. */
const UNSUPPORTED_OS_VERSION = 4;

const run = promisify(execFile);

/**
 * Whether a recording can have the sound of other apps. macOS asks for the
 * permission the first time. "denied" also when the capture cannot start.
 */
export async function checkSystemAudio(): Promise<SystemAudio> {
  const binaryPath = assertAudioCaptureBinaryExists();
  try {
    await run(
      binaryPath,
      ["--mode", "system", "--check-system-audio-permission"],
      {
        timeout: PROBE_TIMEOUT_MS,
        killSignal: "SIGKILL",
        // The helper writes audio until the user has answered.
        maxBuffer: Infinity,
      },
    );
    return "on";
  } catch (error) {
    logger.noteRecording.warn("System audio is not available", {
      error: errorMessage(error),
    });
    return (error as { code?: unknown }).code === UNSUPPORTED_OS_VERSION
      ? "unsupported"
      : "denied";
  }
}
