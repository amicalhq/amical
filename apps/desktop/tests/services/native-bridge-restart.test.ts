import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { NativeBridge } from "../../src/services/platform/native-bridge-service";

it("starts a new helper only after the old one has closed", () => {
  const bridge = Object.create(NativeBridge.prototype);
  const kill = vi.fn();
  const proc = Object.assign(new EventEmitter(), { kill });
  bridge.logger = { info: vi.fn() };
  bridge.startHelperProcess = vi.fn();
  bridge.proc = proc;

  bridge.restartHelper();
  bridge.restartHelper();
  expect(kill).toHaveBeenCalledTimes(1);
  expect(bridge.startHelperProcess).not.toHaveBeenCalled();

  proc.emit("close", null, "SIGTERM");
  expect(bridge.startHelperProcess).toHaveBeenCalledTimes(1);
});
