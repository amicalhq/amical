import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

const workerMocks = vi.hoisted(() => ({
  construct: vi.fn(),
  exec: vi.fn<
    (
      method: string,
      args: unknown[],
      onPiece?: (piece: string) => void,
    ) => Promise<unknown>
  >(),
  terminate: vi.fn<() => Promise<void>>(),
}));

vi.mock("../../src/pipeline/utils/simple-fork-wrapper", () => ({
  SimpleForkWrapper: class {
    constructor(workerFileName: string) {
      workerMocks.construct(workerFileName);
    }

    exec(method: string, args: unknown[], onPiece?: (piece: string) => void) {
      return onPiece
        ? workerMocks.exec(method, args, onPiece)
        : workerMocks.exec(method, args);
    }

    terminate() {
      return workerMocks.terminate();
    }
  },
}));

vi.mock("../../src/pipeline/utils/local-gpu-policy", () => ({
  resolveLocalGpuDecision: async () => ({ useGpu: false, reason: "test" }),
}));

import type { FormattingPrompt } from "@amical/prompts";
import {
  LocalLlamaEngine,
  type LocalLlamaModel,
} from "../../src/pipeline/providers/formatting/local-llama-engine";

const MINUTE_MS = 60 * 1000;
const model: LocalLlamaModel = {
  path: "/models/gemma.gguf",
  chatFormat: "gemma4",
};
const promptOf = (kind: FormattingPrompt["kind"]): FormattingPrompt => ({
  systemPrompt: "system",
  userPrompt: (input) => `<input>${input}</input>`,
  kind,
});
const params = { text: "hello world", prompt: promptOf("format") };

describe("LocalLlamaEngine", () => {
  let busy: boolean;
  let engine: LocalLlamaEngine;

  beforeEach(() => {
    vi.clearAllMocks();
    busy = false;
    engine = new LocalLlamaEngine(() => busy, vi.fn());
    workerMocks.terminate.mockResolvedValue(undefined);
    workerMocks.exec.mockImplementation(async (method) => {
      switch (method) {
        case "countTokens":
          return 400;
        case "generate":
          return {
            text: "Hello, world.</output>",
            promptTokens: 500,
            generatedTokens: 5,
            promptMs: 1,
            generateMs: 1,
            stopReason: "eog",
          };
        default:
          return undefined;
      }
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("formats in one worker, with an output limit that scales with the input", async () => {
    const formatter = engine.formatter(model);

    await expect(formatter.format(params)).resolves.toBe("Hello, world.");
    await expect(formatter.format(params)).resolves.toBe("Hello, world.");

    expect(workerMocks.construct).toHaveBeenCalledExactlyOnceWith(
      "llama-worker-fork.js",
    );
    expect(workerMocks.exec).toHaveBeenCalledWith("loadModel", [
      model.path,
      false,
    ]);
    // 400 input tokens × 1.15 + 64
    expect(workerMocks.exec).toHaveBeenCalledWith("generate", [
      expect.stringContaining("hello world"),
      524,
    ]);
  });

  it("gives a Draft a fixed output limit", async () => {
    await expect(
      engine
        .formatter(model)
        .format({ text: "write a reply", prompt: promptOf("instruct") }),
    ).resolves.toBe("Hello, world.");

    expect(workerMocks.exec).not.toHaveBeenCalledWith(
      "countTokens",
      expect.anything(),
    );
    expect(workerMocks.exec).toHaveBeenCalledWith("generate", [
      expect.stringContaining("write a reply"),
      1024,
    ]);
  });

  it("fails a Draft without output, keeps the text for formatting, and keeps the model loaded", async () => {
    workerMocks.exec.mockImplementation(async (method) =>
      method === "generate"
        ? { text: "</output>", promptMs: 1, generateMs: 1 }
        : 400,
    );
    const { format } = engine.formatter(model);

    await expect(
      format({ text: "write a reply", prompt: promptOf("instruct") }),
    ).rejects.toThrow();
    await expect(format(params)).resolves.toBe("hello world");
    expect(workerMocks.terminate).not.toHaveBeenCalled();
  });

  it("stops the worker after a failed call; the next call starts a new one", async () => {
    workerMocks.exec.mockRejectedValueOnce(new Error("model failed to load"));

    await expect(engine.formatter(model).format(params)).rejects.toThrow(
      "model failed to load",
    );
    expect(workerMocks.terminate).toHaveBeenCalledOnce();

    await expect(engine.formatter(model).format(params)).resolves.toBe(
      "Hello, world.",
    );
    expect(workerMocks.construct).toHaveBeenCalledTimes(2);
  });

  it("unloads after the idle time, not while busy, never when kept loaded", async () => {
    vi.useFakeTimers();
    engine.setIdleUnloadMinutes(0);
    await engine.prewarm(model);
    await vi.advanceTimersByTimeAsync(120 * MINUTE_MS);
    expect(workerMocks.terminate).not.toHaveBeenCalled();

    busy = true;
    engine.setIdleUnloadMinutes(10);
    await vi.advanceTimersByTimeAsync(10 * MINUTE_MS);
    expect(workerMocks.terminate).not.toHaveBeenCalled();

    busy = false;
    await vi.advanceTimersByTimeAsync(10 * MINUTE_MS);
    expect(workerMocks.terminate).toHaveBeenCalledOnce();
  });

  describe("chat", () => {
    let endChat: (reason: string) => void;
    let failChat: (error: Error) => void;
    const onPiece = vi.fn();
    const chat = (signal?: AbortSignal) =>
      engine.chat(model, { prompt: "P", maxTokens: 9, signal, onPiece });
    const started = () =>
      vi.waitFor(() =>
        expect(workerMocks.exec).toHaveBeenCalledWith(
          "chat",
          [{ prompt: "P", maxTokens: 9, contextTokens: 32_768 }],
          onPiece,
        ),
      );
    beforeEach(() => {
      const exec = workerMocks.exec.getMockImplementation()!;
      workerMocks.exec.mockImplementation((method, args, onPiece) => {
        if (method === "chat")
          return new Promise((resolve, reject) => {
            endChat = resolve;
            failChat = reject;
          });
        if (method === "stopChat") endChat("stopped");
        return exec(method, args, onPiece);
      });
    });

    it("waits while a dictation runs, and stays loaded", async () => {
      vi.useFakeTimers();
      const reply = chat();
      await started();
      busy = true;
      engine.busyChanged();
      expect(workerMocks.exec).toHaveBeenLastCalledWith("holdChat", [true]);
      await expect(engine.formatter(model).format(params)).resolves.toBe(
        "Hello, world.",
      );
      busy = false;
      engine.busyChanged();
      expect(workerMocks.exec).toHaveBeenLastCalledWith("holdChat", [false]);
      await vi.advanceTimersByTimeAsync(15 * MINUTE_MS);
      expect(workerMocks.terminate).not.toHaveBeenCalled();

      endChat("eog");
      await expect(reply).resolves.toEqual({ stopReason: "eog" });
      await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
      expect(workerMocks.exec).toHaveBeenLastCalledWith("freeChat", []);
      await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
      expect(workerMocks.terminate).toHaveBeenCalledOnce();
    });

    it("stops at an abort, and keeps the model loaded", async () => {
      const abort = new AbortController();
      const reply = chat(abort.signal);
      await started();
      abort.abort();

      await expect(reply).rejects.toBe(abort.signal.reason);
      expect(workerMocks.terminate).not.toHaveBeenCalled();
    });

    it("does not start after an abort during the load", async () => {
      const abort = new AbortController();
      const reply = chat(abort.signal);
      abort.abort();

      await expect(reply).rejects.toBe(abort.signal.reason);
      expect(workerMocks.exec).not.toHaveBeenCalledWith(
        "chat",
        expect.anything(),
        expect.anything(),
      );
    });

    it("fails when the model is unloaded", async () => {
      vi.useFakeTimers();
      const reply = chat();
      await started();
      workerMocks.terminate.mockImplementation(async () =>
        failChat(new Error("worker was stopped")),
      );
      const failed = expect(reply).rejects.toThrow("was stopped");
      await engine.release();
      await failed;
      // Nothing may call the stopped worker: that starts it again.
      workerMocks.exec.mockClear();
      await vi.advanceTimersByTimeAsync(15 * MINUTE_MS);
      expect(workerMocks.exec).not.toHaveBeenCalled();
    });
  });

  it("rejects calls after dispose", async () => {
    await engine.prewarm(model);
    await engine.dispose();

    expect(workerMocks.terminate).toHaveBeenCalledOnce();
    await expect(engine.prewarm(model)).rejects.toThrow("disposed");
    expect(workerMocks.construct).toHaveBeenCalledOnce();
  });
});
