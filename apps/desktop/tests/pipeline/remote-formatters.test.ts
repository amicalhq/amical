import { asSchema } from "ai";
import { z } from "zod";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { LANGUAGE_ENDPOINTS } from "../../src/constants/remote-providers";
import { OpenAICompatibleFormatter } from "../../src/pipeline/providers/formatting/openai-compatible-formatter";
import { OpenRouterProvider } from "../../src/pipeline/providers/formatting/openrouter-formatter";

const completionResponse = () =>
  new Response(
    JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      created: 1,
      model: "test-model",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "<output>formatted</output>",
          },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 1,
        completion_tokens: 1,
        total_tokens: 2,
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

describe("remote formatters", () => {
  const formatParams = {
    text: "raw",
    prompt: {
      systemPrompt: "system",
      userPrompt: (input: string) => `<input>${input}</input>`,
      kind: "format" as const,
    },
  };
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation(completionResponse);
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses Chat Completions for OpenAI-compatible endpoints", async () => {
    const formatter = new OpenAICompatibleFormatter(
      "test-key",
      "https://compatible.test/v1",
      "test-model",
    );

    await expect(formatter.format(formatParams)).resolves.toBe("formatted");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://compatible.test/v1/chat/completions");
    const headers = new Headers(init.headers);
    expect(headers.get("http-referer")).toBe(null);
    expect(headers.get("x-title")).toBe(null);
    const body = JSON.parse(String(init.body));
    expect(body).toEqual(
      expect.objectContaining({ model: "test-model", max_tokens: 5000 }),
    );
    expect(body.messages.map(({ role }: { role: string }) => role)).toEqual([
      "system",
      "user",
    ]);
  });

  it("uses the selected Xindu endpoint without OpenRouter headers", async () => {
    const endpoint = LANGUAGE_ENDPOINTS.find((item) => item.value === "xindu");
    expect(endpoint?.keyURL).toBe("https://xindu.xyz");
    const formatter = new OpenAICompatibleFormatter(
      "xindu-test",
      endpoint!.baseURL,
      "claude-opus-5-6",
    );

    await expect(formatter.format(formatParams)).resolves.toBe("formatted");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://xindu.xyz/v1/chat/completions");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer xindu-test");
    expect(headers.get("http-referer")).toBeNull();
    expect(JSON.parse(String(init.body)).model).toBe("claude-opus-5-6");
  });

  it("keeps OpenRouter formatting on its Chat Completions endpoint", async () => {
    const formatter = new OpenRouterProvider("test-key", "test-model");

    await expect(formatter.format(formatParams)).resolves.toBe("formatted");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const headers = new Headers(init.headers);
    expect(headers.get("http-referer")).toBe("https://amical.ai");
    expect(headers.get("x-title")).toBe("Amical");
    const body = JSON.parse(String(init.body));
    expect(body).toEqual(
      expect.objectContaining({ model: "test-model", max_tokens: 5000 }),
    );
    expect(body.messages.map(({ role }: { role: string }) => role)).toEqual([
      "system",
      "user",
    ]);
  });

  it("converts Zod 4 object schemas without degrading them to strings", () => {
    expect(asSchema(z.object({ value: z.string() })).jsonSchema).toEqual(
      expect.objectContaining({ type: "object" }),
    );
  });
});
