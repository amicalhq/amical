import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { generateText, type LanguageModel } from "ai";
import { createOllama } from "ollama-ai-provider-v2";
import type { SdkModel } from "./local-llama-chat-model";
import { PROVIDER_TYPES } from "../../../constants/provider-types";
import type { Model } from "../../../db/schema";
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
/** An error in place of a cut when the text is longer than the context. */
const OLLAMA_NO_CUT = { truncate: false, shift: false };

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
        ...OLLAMA_NO_CUT,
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

/** An Ollama model for the AI SDK. Null when Ollama has no address. */
export async function createOllamaSdkModel(
  settingsService: SettingsService,
  modelId: string,
): Promise<LanguageModel | null> {
  const config = await settingsService.getOllamaConfig();
  if (!config?.url) return null;
  const ollama = createOllama({
    baseURL: `${normalizeOllamaUrl(config.url)}/api`,
    headers: { "User-Agent": getUserAgent() },
    // The package turns thinking off, and some models then write their
    // thoughts as text; without `think`, Ollama keeps them apart.
    fetch: (url, init) => {
      const { think: _, ...body } = JSON.parse(String(init?.body));
      const options = { ...body.options, num_ctx: OLLAMA_CONTEXT_TOKENS };
      return fetch(url, {
        ...init,
        body: JSON.stringify({ ...body, ...OLLAMA_NO_CUT, options }),
      });
    },
  });
  // Its types come from another copy of the same SDK package.
  return ollama(modelId) as SdkModel;
}

/**
 * The model of a provider for the AI SDK. Null when the provider has no
 * settings, or is not one of these.
 */
export async function createSdkLanguageModel(
  settingsService: SettingsService,
  provider: Model["providerType"],
  modelId: string,
): Promise<LanguageModel | null> {
  const headers = { "User-Agent": getUserAgent() };
  switch (provider) {
    case PROVIDER_TYPES.openRouter: {
      const config = await settingsService.getOpenRouterConfig();
      if (!config?.apiKey) return null;
      return createOpenRouter({
        apiKey: config.apiKey,
        headers,
        // For a small model it is on by default, and cuts a long prompt.
        extraBody: {
          plugins: [{ id: "context-compression", enabled: false }],
        },
      })(modelId);
    }
    case PROVIDER_TYPES.openAICompatible: {
      const config = await settingsService.getOpenAICompatibleConfig();
      if (!config?.apiKey || !config?.baseURL) return null;
      const { apiKey, baseURL } = config;
      return createOpenAI({
        apiKey,
        baseURL,
        name: "openai-compatible",
        headers,
      }).chat(modelId);
    }
    default:
      return null;
  }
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
  if (provider === PROVIDER_TYPES.ollama) {
    const config = await settingsService.getOllamaConfig();
    return config?.url ? ollamaGenerate(config.url, modelId) : null;
  }
  const model = await createSdkLanguageModel(
    settingsService,
    provider,
    modelId,
  );
  return model && sdkGenerate(model);
}
