import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { RecordingFiles } from "../../../src/services/note-recording/recording-files";
import { cloudMode, testPcm, testSpec } from "./harness";

const ALIGNED = 480 * 32;

describe("recording files", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "recording-files-"));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const create = (id = "rec_1") =>
    RecordingFiles.create(root, cloudMode(), testSpec(["mic", "system"], id));

  it("writes one file per track without a header and reads any part", async () => {
    const files = create();
    const pcm = testPcm(100, 1);
    files.append("mic", pcm.subarray(0, 1000));
    files.append("mic", pcm.subarray(1000));
    expect(files.capturedBytes("mic")).toBe(pcm.length);
    expect(files.capturedBytes("system")).toBe(0);
    expect(fs.readFileSync(path.join(files.dir, "mic.pcm"))).toEqual(pcm);
    expect(await files.read("mic", 990, 20)).toEqual(pcm.subarray(990, 1010));
    await expect(files.read("mic", pcm.length - 4, 8)).rejects.toThrow();
  });

  it("pads all tracks to the same whole number of packets", async () => {
    const files = create();
    const pcm = testPcm(1000, 1);
    files.append("mic", pcm);
    files.append("system", pcm.subarray(0, 100));
    files.endCapture();
    const end = 3 * ALIGNED;
    expect(files.captureEndBytes).toBe(end);
    for (const track of ["mic", "system"] as const) {
      expect(files.capturedBytes(track)).toBe(end);
      expect(fs.statSync(path.join(files.dir, `${track}.pcm`)).size).toBe(end);
    }
    for (const packetMs of [16, 20, 32, 40, 60, 80, 120]) {
      expect(end % (packetMs * 32)).toBe(0);
    }
    const system = await files.read("system", 0, end);
    expect(system.subarray(0, 100)).toEqual(pcm.subarray(0, 100));
    expect(system.subarray(100).every((byte) => byte === 0)).toBe(true);
  });

  it("opens audio whose capture end could not be saved, without a write", () => {
    const files = create();
    files.append("mic", testPcm(700, 3));
    files.close();
    const saved = path.join(files.dir, "recording.json");
    const before = fs.readFileSync(saved, "utf8");
    const opened = RecordingFiles.open(root, files.recordingId);
    expect(opened.captureEndBytes).toBe(2 * ALIGNED);
    expect(fs.readFileSync(saved, "utf8")).toBe(before);
    opened.close();
  });

  it("loads what an earlier run left and ends its capture", () => {
    const files = create();
    const pcm = testPcm(700, 3);
    files.append("mic", pcm);
    // A crash in the middle of a write leaves any number of bytes.
    files.append("system", pcm.subarray(0, 4321));
    files.saveNegotiated({ packetDurationMs: 40, windowPackets: 750 });
    files.close();

    const [loaded, ...others] = RecordingFiles.loadAll(root);
    expect(others).toEqual([]);
    expect(loaded).toMatchObject({
      recordingId: "rec_1",
      userId: "user-1",
      spec: testSpec(["mic", "system"], "rec_1"),
      captureEndBytes: 2 * ALIGNED,
      negotiated: { packetDurationMs: 40, windowPackets: 750 },
      uploaded: false,
    });
    expect(loaded!.capturedBytes("system")).toBe(2 * ALIGNED);

    loaded!.markUploaded();
    loaded!.close();
    expect(RecordingFiles.loadAll(root)[0]).toMatchObject({
      captureEndBytes: 2 * ALIGNED,
      uploaded: true,
    });
  });

  it("loads an older file without processing and owner as a cloud recording of its user", () => {
    const files = create();
    files.close();
    const file = path.join(files.dir, "recording.json");
    const { processing, ownerAccountId, ...older } = JSON.parse(
      fs.readFileSync(file, "utf8"),
    );
    expect({ processing, ownerAccountId }).toEqual({
      processing: "cloud",
      ownerAccountId: "user-1",
    });
    fs.writeFileSync(file, JSON.stringify(older));

    const [loaded] = RecordingFiles.loadAll(root);
    expect(loaded).toMatchObject({
      userId: "user-1",
      processing: "cloud",
      ownerAccountId: "user-1",
    });
    loaded!.close();
  });

  it("keeps a folder that it cannot read", () => {
    const files = create("rec_bad");
    files.close();
    fs.writeFileSync(path.join(files.dir, "recording.json"), "{");
    create("rec_good").close();
    expect(
      RecordingFiles.loadAll(root).map(({ recordingId }) => recordingId),
    ).toEqual(["rec_good"]);
    expect(fs.existsSync(path.join(files.dir, "mic.pcm"))).toBe(true);
  });

  it("has no recordings without a folder", () => {
    expect(RecordingFiles.loadAll(path.join(root, "none"))).toEqual([]);
  });

  it("deletes the folder", async () => {
    const files = create();
    await files.delete();
    expect(fs.existsSync(files.dir)).toBe(false);
  });
});
