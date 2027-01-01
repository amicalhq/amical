import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ModelService } from "../../src/services/model-service";
import { SettingsService } from "../../src/services/settings-service";

const baseURL = "https://gateway.example/v1";
const models = () =>
  Reflect.construct(ModelService, [SettingsService.createForTests(), {}]);

afterEach(() => vi.unstubAllGlobals());

describe("provider model discovery", () => {
  it.each([
    { error: "invalid key", data: [{ id: "stale" }] },
    { error: { message: "private detail" }, data: [] },
    { data: "not a catalog" },
    { data: [{ id: "  " }] },
  ])(
    "rejects an unsuccessful model list during setup and sync",
    async (reply) => {
      vi.stubGlobal("fetch", async () => Response.json(reply));
      const service = models();
      const result = await service.validateOpenAICompatibleConnection(
        baseURL,
        "test",
      );
      expect(result.success).toBe(false);
      expect(result.error).not.toContain("private detail");
      await expect(
        service.fetchOpenAICompatibleModels(baseURL, "test"),
      ).rejects.toThrow("model list");
    },
  );

  it("does not treat an HTML login page as a connected provider", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>sign in</html>"));
    const result = await models().validateOpenAICompatibleConnection(
      baseURL,
      "test",
    );
    expect(result.success).toBe(false);
    expect(result.error).not.toContain("sign in");
  });

  it("rejects an OpenRouter error even when there are model rows", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ error: "unavailable", data: [{ id: "stale" }] }),
    );
    await expect(models().fetchOpenRouterModels("test")).rejects.toThrow(
      "model list",
    );
  });

  it("accepts a genuinely empty catalog and preserves non-chat filtering", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(
        Response.json({
          error: null,
          data: [
            { id: "a/b", context_window: 32000 },
            { id: "text-embedding" },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetch);
    const service = models();
    await expect(
      service.validateOpenAICompatibleConnection(baseURL, "test"),
    ).resolves.toEqual({ success: true });
    await expect(
      service.fetchOpenAICompatibleModels(baseURL, "test"),
    ).resolves.toMatchObject([{ id: "a/b", context: "32k" }]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
