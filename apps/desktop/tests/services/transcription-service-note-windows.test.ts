import { beforeEach, describe, expect, it, vi } from "vitest";

const whisper = vi.hoisted(() => ({
  transcribeWindow: vi.fn(async () => ({ text: " hello", modelId: "model" })),
  dispose: vi.fn(async () => undefined),
}));

vi.mock("../../src/pipeline/providers/transcription/whisper-provider", () => ({
  WhisperProvider: vi.fn(function () {
    return whisper;
  }),
}));

vi.mock(
  "../../src/pipeline/providers/transcription/amical-cloud-provider",
  () => ({
    AmicalCloudProvider: vi.fn(function () {
      return { dispose: vi.fn(async () => undefined) };
    }),
  }),
);

import type { AuthService } from "../../src/services/auth-service";
import type { ModelService } from "../../src/services/model-service";
import type { SettingsService } from "../../src/services/settings-service";
import type { TelemetryService } from "../../src/services/telemetry-service";
import { TranscriptionService } from "../../src/services/transcription-service";
import type { VADService } from "../../src/services/vad-service";

describe("TranscriptionService: windows of a meeting recording", () => {
  let service: TranscriptionService;
  let vad: { processAudioFrame: ReturnType<typeof vi.fn>; reset: () => void };
  const frames = (count: number) =>
    Array.from({ length: count }, () => new Float32Array(512));
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  beforeEach(() => {
    vi.clearAllMocks();
    vad = {
      processAudioFrame: vi.fn(async () => ({
        probability: 0.7,
        isSpeaking: true,
      })),
      reset: vi.fn(),
    };
    service = TranscriptionService.createForTests(
      {} as ModelService,
      vad as unknown as VADService,
      { on: vi.fn(), off: vi.fn() } as unknown as SettingsService,
      new Proxy({} as Record<string, unknown>, {
        get: (target, key) => (target[key as string] ??= vi.fn()),
      }) as unknown as TelemetryService,
      {} as AuthService,
      null,
      null,
    );
  });

  it("scores a batch of frames from a clean VAD state", async () => {
    expect(await service.scoreNoteFrames(frames(120))).toEqual(
      new Array(100).fill(0.7),
    );
    expect(vad.reset).toHaveBeenCalledTimes(1);
  });

  it("does not touch the VAD state of a dictation: busy until it ends", async () => {
    service.beginStreamingSession("dictation");
    expect(await service.scoreNoteFrames(frames(10))).toBe("busy");
    expect(vad.reset).not.toHaveBeenCalled();
    expect(vad.processAudioFrame).not.toHaveBeenCalled();

    await service.cancelStreamingSession("dictation");
    expect(await service.scoreNoteFrames(frames(10))).toHaveLength(10);
  });

  it("starts the decode of a window only when the dictation has ended", async () => {
    service.beginStreamingSession("dictation");
    const audio = new Float32Array(16_000);
    const context = { vocabulary: ["word"], previousText: "before" };
    const decoded = service.transcribeNoteWindow(audio, context);
    await settled();
    expect(whisper.transcribeWindow).not.toHaveBeenCalled();

    await service.cancelStreamingSession("dictation");
    expect(await decoded).toEqual({ text: " hello", modelId: "model" });
    expect(whisper.transcribeWindow).toHaveBeenCalledWith(audio, context);
  });

  it("starts a model call of a summary only when the dictation has ended", async () => {
    service.beginStreamingSession("dictation");
    const result = {
      text: "summary",
      stopReason: "stop" as const,
      inputTokens: 10,
      outputTokens: 2,
    };
    const client = {
      modelId: "model",
      local: true,
      context: "small" as const,
      countTokens: vi.fn(async () => 10),
      generate: vi.fn(async () => result),
    };
    const request = { system: "rules", user: "text", maxOutputTokens: 100 };
    const generated = service.generateForNote(client, request);
    await settled();
    expect(client.generate).not.toHaveBeenCalled();

    await service.cancelStreamingSession("dictation");
    expect(await generated).toBe(result);
    expect(client.generate).toHaveBeenCalledWith(request);
  });
});
