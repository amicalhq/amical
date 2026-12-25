import { FormattingProvider, FormatParams } from "../../core/pipeline-types";
import { logger } from "../../../main/logger";
import { normalizeOllamaUrl } from "../../../utils/provider-utils";
import { getUserAgent } from "../../../utils/http-client";
import { readReply } from "./read-reply";

export class OllamaFormatter implements FormattingProvider {
  readonly name = "ollama";

  constructor(
    private ollamaUrl: string,
    private model: string,
  ) {
    this.ollamaUrl = normalizeOllamaUrl(ollamaUrl);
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
        endpoint: `${this.ollamaUrl}/api/chat`,
        model: this.model,
        stream: false,
        options: {
          temperature: 0.1,
          num_predict: 5000,
        },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPromptContent },
        ],
      };

      logger.pipeline.debug("Formatting LLM request payload", requestPayload);

      // Use Ollama's chat endpoint for system/user message structure
      const response = await fetch(requestPayload.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": getUserAgent(),
        },
        body: JSON.stringify({
          model: requestPayload.model,
          messages: requestPayload.messages,
          stream: requestPayload.stream,
          options: requestPayload.options,
        }),
      });

      if (!response.ok) {
        throw new Error(`Ollama API error: ${response.status}`);
      }

      const data = await response.json();
      const aiResponse = data.message?.content ?? "";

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
