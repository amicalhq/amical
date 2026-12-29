import { ASK_TOOLS } from "@amical/prompts";
import { isStepCount, jsonSchema, streamText, tool } from "ai";
import { describe, expect, it, vi } from "vite-plus/test";
import { localLlamaChatModel } from "../../src/pipeline/providers/formatting/local-llama-chat-model";
import type { LocalLlamaEngine } from "../../src/pipeline/providers/formatting/local-llama-engine";

describe("local chat model", () => {
  it("thinks, calls a tool, and goes on after the text that it wrote", async () => {
    // Each special token is a piece of its own.
    const replies = [
      [
        ...["<|channel>", "thought\n", "I search.\n", "<channel|>"],
        ...["<|tool_call>", "call:search_notes{limit:8,query:"],
        ...['<|"|>', 'the "plan", a:b', '<|"|>', "}", "<tool_call|>"],
      ],
      ["Found it.", "<channel|>", "We ship", " on Monday."],
    ];
    const prompts: string[] = [];
    const engine = {
      chat: vi.fn(async (_model, { prompt, onPiece }) => {
        prompts.push(prompt);
        replies.shift()!.forEach(onPiece);
        return { stopReason: "eog" as const };
      }),
    } as unknown as LocalLlamaEngine;
    const execute = vi.fn(async (_input: unknown) => "RESULT");
    const result = streamText({
      model: localLlamaChatModel(engine, { path: "", chatFormat: "gemma4" }),
      instructions: "Be short.",
      messages: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello." },
        { role: "user", content: "When do we ship?" },
      ],
      tools: Object.fromEntries(
        ASK_TOOLS.map(({ name, description, inputSchema }) => [
          name,
          tool({ description, inputSchema: jsonSchema(inputSchema), execute }),
        ]),
      ),
      stopWhen: isStepCount(3),
    });

    expect(await result.text).toBe("We ship on Monday.");
    expect(execute.mock.calls[0][0]).toEqual({
      limit: 8,
      query: 'the "plan", a:b',
    });
    const [first, second] = prompts;
    expect(first).toMatch(
      /^<\|turn>system\n<\|think\|>\nBe short\.<\|tool>declaration:search_notes\{/,
    );
    // An argument that can be null is not required.
    expect(first).toContain('required:[<|"|>query<|"|>],');
    expect(first).toMatch(
      /<tool\|><turn\|>\n<\|turn>user\nHi<turn\|>\n<\|turn>model\nHello\.<turn\|>\n<\|turn>user\nWhen do we ship\?<turn\|>\n<\|turn>model\n$/,
    );
    // So that the engine reads only the new part.
    expect(second).toBe(
      first +
        "<|channel>thought\nI search.\n<channel|>" +
        '<|tool_call>call:search_notes{limit:8,query:<|"|>the "plan", a:b<|"|>}<tool_call|>' +
        '<|tool_response>response:search_notes{value:<|"|>RESULT<|"|>}<tool_response|>' +
        "<|channel>thought\n",
    );
  });
});
