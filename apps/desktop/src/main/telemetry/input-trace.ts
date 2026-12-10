import fs from "node:fs";
import path from "node:path";
import { app, contentTracing } from "electron";
import { logger } from "../logger";

// Local diagnostic for pages that stop getting input. While a file named
// "input-trace" is in the user data folder, Chromium records input events in
// a ring buffer. When a page stops getting input (or on SIGUSR2), the trace
// is saved to the logs folder. It shows the last event the browser sent and
// the last event each page received. One save per app run; recording stops
// after it.

const MARKER_FILE = "input-trace";
const BUFFER_SIZE_KB = 32 * 1024;

let recording = false;

export async function startInputTrace(): Promise<void> {
  if (!fs.existsSync(path.join(app.getPath("userData"), MARKER_FILE))) return;
  try {
    await contentTracing.startRecording({
      included_categories: ["input", "__metadata"],
      recording_mode: "record-continuously",
      trace_buffer_size_in_kb: BUFFER_SIZE_KB,
    });
  } catch (error) {
    logger.main.error("Input trace failed to start", { error });
    return;
  }
  recording = true;
  // Node cannot listen for SIGUSR2 on Windows.
  if (process.platform !== "win32") {
    process.on("SIGUSR2", () => void saveInputTrace("manual"));
  }
  logger.main.info("Input trace recording");
}

export async function saveInputTrace(reason: string): Promise<void> {
  if (!recording) return;
  recording = false;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  try {
    const filePath = await contentTracing.stopRecording(
      path.join(app.getPath("logs"), `input-trace-${stamp}.json`),
    );
    logger.main.warn("Input trace saved", { reason, filePath });
  } catch (error) {
    logger.main.error("Input trace failed to save", { reason, error });
  }
}
