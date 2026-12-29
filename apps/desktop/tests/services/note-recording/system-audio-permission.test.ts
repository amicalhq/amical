import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { assertAudioCaptureBinaryExists } from "../../../src/services/note-recording/capture-binary";
import { checkSystemAudio } from "../../../src/services/note-recording/system-audio-permission";

vi.mock("../../../src/services/note-recording/capture-binary", () => ({
  assertAudioCaptureBinaryExists: vi.fn(),
}));

describe("system audio permission", () => {
  it.each([
    [0, "on"],
    [1, "denied"],
    [3, "denied"],
    [4, "unsupported"],
  ])("exit code %i of the helper means %s", async (code, expected) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "system-audio-"));
    onTestFinished(() => fs.rmSync(dir, { recursive: true }));
    const helper = path.join(dir, "helper");
    fs.writeFileSync(helper, `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 });
    vi.mocked(assertAudioCaptureBinaryExists).mockReturnValue(helper);
    expect(await checkSystemAudio()).toBe(expected);
  });

  it("waits for the answer also when the helper has written much audio", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "system-audio-"));
    onTestFinished(() => fs.rmSync(dir, { recursive: true }));
    const helper = path.join(dir, "helper");
    fs.writeFileSync(helper, "#!/bin/sh\nhead -c 2000000 /dev/zero\n", {
      mode: 0o755,
    });
    vi.mocked(assertAudioCaptureBinaryExists).mockReturnValue(helper);
    expect(await checkSystemAudio()).toBe("on");
  });
});
