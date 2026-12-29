import { Effect } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { resolveAskModel } from "../../../src/services/ask/resolve-ask-model";

vi.mock("../../../src/services/ask/cloud-model", () => ({
  cloudAskModel: () => "cloud",
}));
vi.mock("../../../src/services/ask/provider-model", () => ({
  providerAskModel: ({ model }: { model: object }) => ["provider", model],
}));
vi.mock("../../../src/services/transcription/prepare-transcript-text", () => ({
  resolveLanguageModel: async (
    _services: unknown,
    config: { modelId?: string },
  ) => {
    const providerType = config.modelId?.split("::")[0];
    return providerType ? { model: { id: "m", providerType } } : {};
  },
}));

const resolve = (modelId: string | undefined, signedIn = true) =>
  resolveAskModel({
    authService: {
      getAuthState: () =>
        Effect.succeed({ isAuthenticated: signedIn, userInfo: { sub: "u1" } }),
    },
    settingsService: {
      getFormatterConfig: async () => ({ enabled: true, modelId }),
      getOpenRouterConfig: async () => ({ apiKey: "key" }),
      getOllamaConfig: async () => ({ url: "http://localhost:11434" }),
    },
    modelService: {},
    transcriptionService: { localChatModel: () => "local" },
  } as unknown as Parameters<typeof resolveAskModel>[0]);

describe("resolveAskModel", () => {
  it("uses the model that the user chose, also when signed in", async () => {
    expect(await resolve("system-amical::speech::amical-cloud")).toBe("cloud");
    expect(await resolve("openrouter::language::m")).toEqual([
      "provider",
      expect.objectContaining({ modelId: "m" }),
    ]);
    expect(await resolve("ollama::language::m")).toEqual([
      "provider",
      expect.objectContaining({ modelId: "m" }),
    ]);
    expect(await resolve("local-llama::language::m")).toEqual([
      "provider",
      "local",
    ]);
  });

  it("has no model without a choice, or for the cloud without sign-in", async () => {
    expect(await resolve(undefined)).toBeNull();
    expect(
      await resolve("system-amical::speech::amical-cloud", false),
    ).toBeNull();
  });
});
