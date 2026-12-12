import type { LocalChatFormat } from "../../../constants/models";

/**
 * The model turn starts with this tag (prefill). Without it, small models
 * sometimes leave out the tags and the formatter falls back to the raw text.
 * Add it back in front of the generated text before extracting.
 */
export const LOCAL_LLAMA_PREFILL = "<output>";

/**
 * Build the raw prompt in the model's chat format. The addon parses special
 * tokens, and the tokenizer adds <bos>. prefill: how the model turn starts;
 * "" for a call that wants plain text and no tags.
 */
export function buildLocalLlamaPrompt(
  format: LocalChatFormat,
  systemPrompt: string,
  userPrompt: string,
  prefill: string = LOCAL_LLAMA_PREFILL,
): string {
  switch (format) {
    // Gemma 4 E2B template with thinking off (no <|think|> in the system
    // turn). Do not add the empty thought channel of the larger Gemma 4
    // templates: E2B then writes its reasoning as text.
    case "gemma4":
      return (
        `<|turn>system\n${systemPrompt.trim()}<turn|>\n` +
        `<|turn>user\n${userPrompt.trim()}<turn|>\n` +
        `<|turn>model\n${prefill}`
      );
  }
}
