import { spawn } from "node:child_process";
import { app } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { isSilentStart, relaunchApp } from "../../src/main/launch-options";

vi.mock("node:child_process", () => ({
  spawn: vi.fn(() => ({ unref: vi.fn() })),
}));

const originalArgv = process.argv;
const originalPlatform = process.platform;
afterEach(() => {
  process.argv = originalArgv;
  Object.defineProperty(process, "platform", { value: originalPlatform });
  vi.clearAllMocks();
});

it("requires the exact silent-start flag", () => {
  expect(isSilentStart(["Amical", "--silent-start"])).toBe(true);
  expect(isSilentStart(["Amical", "--silent-start=false"])).toBe(false);
  expect(isSilentStart(["Amical"])).toBe(false);
});

it("restarts without silent-start and keeps the other arguments", () => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  process.argv = [
    "Amical",
    "--silent-start",
    "--inspect=9229",
    "--silent-start",
  ];
  relaunchApp();
  expect(app.relaunch).toHaveBeenCalledWith({ args: ["--inspect=9229"] });
  expect(spawn).not.toHaveBeenCalled();
});

it("restarts through its own process on Linux", () => {
  Object.defineProperty(process, "platform", { value: "linux" });
  process.argv = ["Amical", "--silent-start", "--inspect=9229"];
  relaunchApp();
  expect(app.relaunch).not.toHaveBeenCalled();
  expect(spawn).toHaveBeenCalledWith(
    "/bin/bash",
    [
      "-c",
      expect.any(String),
      String(process.pid),
      process.execPath,
      "--inspect=9229",
    ],
    { detached: true, stdio: "ignore" },
  );
});
