import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { generateText, type LanguageModel } from "ai";
import { PROVIDER_TYPES } from "../../../constants/provider-types";
import type { SettingsService } from "../../../services/settings-service";
import type {
  GenerateRequest,
  GenerateResult,
} from "../../../services/meeting-notes/language-model-client";
import { getUserAgent } from "../../../utils/http-client";
import { normalizeOllamaUrl } from "../../../utils/provider-utils";
import type { RemoteFormattingProviderType } from "./remote-formatting-provider-registry";

const TIMEOUT_MS = 120_000;
const TEMPERATURE = 0.1;
/** The context that an Ollama call asks for. Many computers get 4096 without it. */
const OLLAMA_CONTEXT_TOKENS = 32_768;

export type RemoteGenerate = (
  request: GenerateRequest,
) => Promise<GenerateResult>;

const withTimeout = (signal: AbortSignal | undefined) =>
  AbortSignal.any([
    AbortSignal.timeout(TIMEOUT_MS),
    ...(signal ? [signal] : []),
  ]);

function sdkGenerate(model: LanguageModel): RemoteGenerate {
  return async ({ system, user, signal }) => {
    const { text, finishReason, usage } = await generateText({
      model,
      instructions: system,
      prompt: user,
      temperature: TEMPERATURE,
      abortSignal: withTimeout(signal),
    });
    if (finishReason === "content-filter" || finishReason === "error") {
      throw new Error(`The model did not finish: ${finishReason}`);
    }
    return {
      text,
      stopReason: finishReason === "length" ? "length" : "stop",
      inputTokens: usage.inputTokens ?? null,
      outputTokens: usage.outputTokens ?? null,
    };
  };
}

function ollamaGenerate(url: string, model: string): RemoteGenerate {
  const endpoint = `${normalizeOllamaUrl(url)}/api/chat`;
  return async ({ system, user, signal }) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": getUserAgent(),
      },
      body: JSON.stringify({
        model,
        stream: false,
        // An error in place of a cut when the text is longer than the context.
        truncate: false,
        shift: false,
        options: {
          temperature: TEMPERATURE,
          num_ctx: OLLAMA_CONTEXT_TOKENS,
        },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: withTimeout(signal),
    });
    if (!response.ok) {
      throw new Error(
        `Ollama API error: ${response.status} ${await response.text()}`,
      );
    }
    const data = await response.json();
    return {
      text: data.message?.content ?? "",
      stopReason: data.done_reason === "length" ? "length" : "stop",
      inputTokens: data.prompt_eval_count ?? null,
      outputTokens: data.eval_count ?? null,
    };
  };
}

/**
 * The plain call of a provider model, with no tags and no fallback to the
 * input. Null when the provider has no settings.
 */
export async function createRemoteGenerate(
  settingsService: SettingsService,
  provider: RemoteFormattingProviderType,
  modelId: string,
): Promise<RemoteGenerate | null> {
  const headers = { "User-Agent": getUserAgent() };
  switch (provider) {
    case PROVIDER_TYPES.openRouter: {
      const config = await settingsService.getOpenRouterConfig();
      if (!config?.apiKey) return null;
      return sdkGenerate(
        createOpenRouter({
          apiKey: config.apiKey,
          headers,
          // For a small model it is on by default, and cuts a long prompt.
          extraBody: {
            plugins: [{ id: "context-compression", enabled: false }],
          },
        })(modelId),
      );
    }
    case PROVIDER_TYPES.openAICompatible: {
      const config = await settingsService.getOpenAICompatibleConfig();
      if (!config?.apiKey || !config?.baseURL) return null;
      const { apiKey, baseURL } = config;
      return sdkGenerate(
        createOpenAI({
          apiKey,
          baseURL,
          name: "openai-compatible",
          headers,
        }).chat(modelId),
      );
    }
    case PROVIDER_TYPES.ollama: {
      const config = await settingsService.getOllamaConfig();
      return config?.url ? ollamaGenerate(config.url, modelId) : null;
    }
  }
}
