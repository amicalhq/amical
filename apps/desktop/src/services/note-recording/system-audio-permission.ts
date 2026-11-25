import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { logger } from "../../main/logger";
import { assertAudioCaptureBinaryExists } from "./capture-binary";
import { errorMessage } from "./types";

const PROBE_TIMEOUT_MS = 4000;

const run = promisify(execFile);

/**
 * Starts and stops a system audio capture. macOS asks for the permission the
 * first time. False when the capture cannot start.
 */
export async function checkSystemAudioPermission(): Promise<boolean> {
  const binaryPath = assertAudioCaptureBinaryExists();
  try {
    await run(
      binaryPath,
      ["--mode", "system", "--check-system-audio-permission"],
      { timeout: PROBE_TIMEOUT_MS, killSignal: "SIGKILL" },
    );
    return true;
  } catch (error) {
    logger.noteRecording.warn("System audio is not available", {
      error: errorMessage(error),
    });
    return false;
  }
}
