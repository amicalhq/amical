import type { LocalChatFormat } from "../../../constants/models";
import type { ChatCallOptions } from "./local-llama-chat-model";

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

/** Around a text value in the tool calls of Gemma 4. */
export const GEMMA4_QUOTE = '<|"|>';
/** How the model starts to think. The app writes it after a tool result. */
export const GEMMA4_THOUGHT = "<|channel>thought\n";
const quote = (text: string) => `${GEMMA4_QUOTE}${text}${GEMMA4_QUOTE}`;

/**
 * The raw prompt of a chat with tools. The model thinks before it writes: it
 * then uses the tools and the notes much better. A tool result continues the
 * turn of the model, so the prompt after a tool call starts with the one
 * before it.
 */
export function buildGemma4Chat({
  prompt,
  tools = [],
  toolChoice,
}: ChatCallOptions): string {
  const declarations =
    toolChoice?.type === "none" ? "" : tools.map(gemma4Tool).join("");
  let text = "";
  let inModelTurn = false;
  for (const message of prompt) {
    switch (message.role) {
      case "system":
        text += `<|turn>system\n<|think|>\n${message.content.trim()}${declarations}<turn|>\n`;
        break;
      case "user":
        text += `<|turn>user\n${textOf(message.content)}<turn|>\n`;
        break;
      case "assistant":
        if (!inModelTurn) text += "<|turn>model\n";
        inModelTurn = false;
        for (const part of message.content) {
          if (part.type === "text") text += part.text;
          else if (part.type === "reasoning")
            text += `<|channel>${part.text}<channel|>`;
          else if (part.type === "tool-call") {
            text += `<|tool_call>call:${part.toolName}${gemma4Input(part.input)}<tool_call|>`;
            inModelTurn = true;
          }
        }
        if (!inModelTurn) text += "<turn|>\n";
        break;
      case "tool":
        for (const part of message.content) {
          if (part.type !== "tool-result") continue;
          const { toolName, output } = part;
          const value = "value" in output ? output.value : "";
          text += `<|tool_response>response:${toolName}{value:${quote(typeof value === "string" ? value : JSON.stringify(value))}}<tool_response|>`;
        }
    }
  }
  return text + (inModelTurn ? GEMMA4_THOUGHT : "<|turn>model\n");
}

const textOf = (parts: readonly { type: string; text?: string }[]) =>
  parts
    .flatMap(({ type, text }) => (type === "text" && text ? [text] : []))
    .join("");

/** The arguments of a call, for example {limit:8,query:<|"|>plan<|"|>}. */
function gemma4Input(input: unknown): string {
  const args = Object.entries(Object(input))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => {
      const text =
        typeof value === "string" ? quote(value) : JSON.stringify(value);
      return `${name}:${text}`;
    });
  return `{${args.join(",")}}`;
}

type Tool = NonNullable<ChatCallOptions["tools"]>[number];

/** The declaration of a tool whose arguments are texts and numbers. */
function gemma4Tool(tool: Tool): string {
  if (tool.type !== "function") return "";
  // An argument that can be null is not required. Otherwise the model makes up
  // a value for it.
  const required: string[] = [];
  const args = Object.entries(tool.inputSchema.properties ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, schema]) => {
      const { type, description = "" } = Object(schema);
      const [first, ...more] = [type].flat() as string[];
      const nullable = more.includes("null") ? "nullable:true," : "";
      if (!nullable) required.push(name);
      return `${name}:{description:${quote(description)},${nullable}type:${quote(first.toUpperCase())}}`;
    });
  return `<|tool>declaration:${tool.name}{description:${quote(tool.description ?? "")},parameters:{properties:{${args.join(",")}},required:[${required.map(quote).join(",")}],type:${quote("OBJECT")}}}<tool|>`;
}
