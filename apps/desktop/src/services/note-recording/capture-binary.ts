import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import { isWindows } from "../../utils/platform";

const BINARY_NAME = isWindows() ? "audio-capture.exe" : "audio-capture";

export function assertAudioCaptureBinaryExists(): string {
  const binaryPath = app.isPackaged
    ? path.join(process.resourcesPath, BINARY_NAME)
    : path.join(
        app.getAppPath(),
        "..",
        "..",
        "packages",
        "native-helpers",
        "audio-capture",
        "bin",
        BINARY_NAME,
      );
  if (!fs.existsSync(binaryPath)) {
    throw new Error(
      `Audio capture helper not found at ${binaryPath}. Please build it first.`,
    );
  }
  return binaryPath;
}
