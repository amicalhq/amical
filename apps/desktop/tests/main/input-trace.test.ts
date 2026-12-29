import fs from "node:fs";
import path from "node:path";
import { contentTracing } from "electron";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  saveInputTrace,
  startInputTrace,
} from "../../src/main/telemetry/input-trace";
import { TEST_USER_DATA_PATH } from "../helpers/electron-mocks";

const marker = path.join(TEST_USER_DATA_PATH, "input-trace");

describe("input trace", () => {
  afterEach(() => {
    fs.rmSync(marker, { force: true });
    process.removeAllListeners("SIGUSR2");
  });

  it("records only with the marker file and saves once", async () => {
    await startInputTrace();
    await saveInputTrace("unresponsive");
    expect(contentTracing.startRecording).not.toHaveBeenCalled();
    expect(contentTracing.stopRecording).not.toHaveBeenCalled();

    fs.mkdirSync(TEST_USER_DATA_PATH, { recursive: true });
    fs.writeFileSync(marker, "");
    await startInputTrace();
    expect(contentTracing.startRecording).toHaveBeenCalledWith({
      included_categories: ["input", "__metadata"],
      recording_mode: "record-continuously",
      trace_buffer_size_in_kb: 32 * 1024,
    });

    await saveInputTrace("unresponsive");
    await saveInputTrace("manual");
    expect(contentTracing.stopRecording).toHaveBeenCalledOnce();
    expect(contentTracing.stopRecording).toHaveBeenCalledWith(
      expect.stringMatching(/logs[/\\]input-trace-.+\.json$/),
    );
  });
});
