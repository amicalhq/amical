import { createOpenAI } from "@ai-sdk/openai";
import { generateText } from "ai";
import { FormattingProvider, FormatParams } from "../../core/pipeline-types";
import { logger } from "../../../main/logger";
import { getUserAgent } from "../../../utils/http-client";
import { readReply } from "./read-reply";

export class OpenAICompatibleFormatter implements FormattingProvider {
  readonly name = "openai-compatible";

  private provider: ReturnType<typeof createOpenAI>;
  private baseURL: string;

  constructor(
    apiKey: string,
    baseURL: string,
    private model: string,
  ) {
    this.baseURL = baseURL;
    this.provider = createOpenAI({
      apiKey,
      baseURL,
      name: "openai-compatible",
      headers: {
        "User-Agent": getUserAgent(),
      },
    });
  }

  async format(params: FormatParams): Promise<string> {
    try {
      const {
        text,
        prompt: { systemPrompt, userPrompt },
      } = params;
      const userPromptContent = userPrompt(text);
      const requestPayload = {
        provider: this.name,
        endpoint: `${this.baseURL}/chat/completions`,
        model: this.model,
        temperature: 0.1,
        maxTokens: 5000,
        instructions: systemPrompt,
        prompt: userPromptContent,
      };

      logger.pipeline.debug("Formatting LLM request payload", requestPayload);

      const { text: aiResponse } = await generateText({
        model: this.provider.chat(this.model),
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
