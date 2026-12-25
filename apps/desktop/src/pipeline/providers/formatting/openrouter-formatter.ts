import { FormattingProvider, FormatParams } from "../../core/pipeline-types";
import { logger } from "../../../main/logger";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";

import { generateText } from "ai";
import { getUserAgent } from "../../../utils/http-client";
import { readReply } from "./read-reply";

export class OpenRouterProvider implements FormattingProvider {
  readonly name = "openrouter";

  private provider: ReturnType<typeof createOpenRouter>;
  private endpoint = "https://openrouter.ai/api/v1/chat/completions";
  private model: string;

  constructor(apiKey: string, model: string) {
    // Configure OpenRouter provider
    this.provider = createOpenRouter({
      apiKey: apiKey,
      headers: {
        "User-Agent": getUserAgent(),
        "HTTP-Referer": "https://amical.ai",
        "X-Title": "Amical",
      },
    });

    this.model = model;
  }

  async format(params: FormatParams): Promise<string> {
    try {
      const {
        text,
        prompt: { systemPrompt, userPrompt },
      } = params;

      // Build user prompt with context
      const userPromptContent = userPrompt(text);
      const requestPayload = {
        provider: this.name,
        endpoint: this.endpoint,
        model: this.model,
        temperature: 0.1,
        maxTokens: 5000,
        instructions: systemPrompt,
        prompt: userPromptContent,
      };

      logger.pipeline.debug("Formatting LLM request payload", requestPayload);

      const { text: aiResponse } = await generateText({
        model: this.provider(this.model),
        instructions: requestPayload.instructions,
        prompt: requestPayload.prompt,
        temperature: requestPayload.temperature,
        maxOutputTokens: requestPayload.maxTokens,
      });

      logger.pipeline.debug("Formatting LLM raw response", {
        provider: this.name,
        model: this.model,
        rawResponse: aiResponse,
      });

      const formatted = readReply(aiResponse, params, this.model);

      logger.pipeline.debug("Formatting LLM parsed response", {
        provider: this.name,
        original: text,
        formatted,
      });

      return formatted;
    } catch (error) {
      logger.pipeline.error("Formatting failed:", error);
      throw error;
    }
  }
}
