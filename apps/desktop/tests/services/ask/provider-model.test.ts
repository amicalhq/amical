import type { AskToolOutput } from "@amical/api-contracts/apps/v1";
import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vite-plus/test";
import type { AskQuestion } from "../../../src/services/ask/ask-model";
import { providerAskModel } from "../../../src/services/ask/provider-model";

const QUESTION: AskQuestion = {
  chatId: "0b6f7a52-5d0e-4a8e-9a43-5f7c1d1b2a10",
  answerId: "0b6f7a52-5d0e-4a8e-9a43-5f7c1d1b2a11",
  timeZone: "Asia/Tokyo",
  history: [
    { role: "user", text: "When?" },
    { role: "assistant", text: "Monday.", sources: [{ noteId: "nt_a" }] },
  ],
  question: "What do we ship?",
  notes: [
    {
      noteId: "nt_a",
      title: "Sync",
      createdAt: "2026-12-22T01:00:00.000Z",
      typedText: "Ship it.",
      summary: null,
      transcripts: [],
      truncated: false,
    },
  ],
};
type Part = { text: string } | { call: string; input: object };

describe("provider ask model", () => {
  const runTool = vi.fn(
    async (): Promise<AskToolOutput> => ({ error: "No luck." }),
  );
  /** Each reply is one model call. */
  const makeModel = (...replies: Part[][]) =>
    makeModelThatEnds("stop", replies);
  const makeModelThatEnds = (end: "stop" | "length", replies: Part[][]) =>
    new MockLanguageModelV4({
      doStream: async () => {
        const parts = replies.length > 1 ? replies.shift()! : replies[0];
        const calls = parts.some((part) => "call" in part);
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "1" },
              ...parts.map((part, index) =>
                "text" in part
                  ? { type: "text-delta" as const, id: "1", delta: part.text }
                  : {
                      type: "tool-call" as const,
                      toolCallId: `call-${index}`,
                      toolName: part.call,
                      input: JSON.stringify(part.input),
                    },
              ),
              { type: "text-end", id: "1" },
              {
                type: "finish",
                finishReason: {
                  unified: calls ? "tool-calls" : end,
                  raw: undefined,
                },
                usage: {
                  inputTokens: {
                    total: 1,
                    noCache: 1,
                    cacheRead: 0,
                    cacheWrite: 0,
                  },
                  outputTokens: { total: 1, text: 1, reasoning: 0 },
                },
              },
            ],
          }),
        };
      },
    });
  const run = (model: MockLanguageModelV4, question = QUESTION) =>
    Array.fromAsync(
      providerAskModel({ model, maxSilenceMs: null })(question, {
        runTool,
        signal: new AbortController().signal,
      }),
    );
  const promptOf = (model: MockLanguageModelV4, call: number) =>
    JSON.stringify(model.doStreamCalls[call].prompt);

  it("runs the tools of the model, and gives the text without its sources line", async () => {
    const search = { query: "ship", limit: null, from: null, to: null };
    const model = makeModel(
      [{ text: "I look." }, { call: "search_notes", input: search }],
      [{ text: "Ship it.\n\nSour" }, { text: "ces: nt_a" }],
    );

    const events = await run(model);
    expect(events.at(-1)).toEqual({
      type: "done",
      sources: [{ noteId: "nt_a" }],
    });
    expect(
      events.map((event) => ("text" in event ? event.text : "")).join(""),
    ).toBe("I look.\n\nShip it.");
    expect(runTool).toHaveBeenCalledExactlyOnceWith("search_notes", search);
    expect(promptOf(model, 0)).toContain("Ship it.");
    expect(promptOf(model, 0)).toContain("Monday.\\n\\nSources: nt_a");
    expect(promptOf(model, 1)).toContain("Error: No luck.");
  });

  it("must answer in the eighth model call", async () => {
    const model = makeModel([{ call: "get_note", input: { noteId: "nt_a" } }]);
    await expect(run(model)).rejects.toHaveProperty("error.code", "no_answer");

    const choices = model.doStreamCalls.map(({ toolChoice }) => toolChoice);
    expect(choices).toHaveLength(8);
    expect(choices.slice(-2)).toEqual([{ type: "auto" }, { type: "none" }]);
    expect(promptOf(model, 7)).toContain("You can make no more tool calls");
  });

  it("gives the model all the text", async () => {
    const model = makeModel(
      [{ call: "get_note", input: { noteId: "nt_b" } }],
      [{ text: "Fine." }],
    );
    const [note] = QUESTION.notes;
    const long = (word: string) =>
      `${word} `.repeat(100_000) + `end of ${word}`;
    runTool.mockResolvedValueOnce({
      note: { ...note, noteId: "nt_b", typedText: long("other") },
    });
    await run(model, {
      ...QUESTION,
      history: [
        { role: "user", text: long("first") },
        { role: "assistant", text: "Yes." },
      ],
      notes: [{ ...note, typedText: long("focus") }],
    });

    const prompt = promptOf(model, 1);
    for (const word of ["first", "focus", "other"]) {
      expect(prompt).toContain(`end of ${word}`);
    }
  });

  it("fails an answer that the model did not finish, after its text", async () => {
    const texts: string[] = [];
    const answer = async (reply: Part[]) => {
      const model = makeModelThatEnds("length", [reply]);
      const events = providerAskModel({ model, maxSilenceMs: null })(QUESTION, {
        runTool,
        signal: new AbortController().signal,
      });
      for await (const event of events) {
        if (event.type === "text") texts.push(event.text);
      }
    };
    await expect(answer([{ text: "Half an" }])).rejects.toHaveProperty(
      "error.code",
      "cut_short",
    );
    expect(texts.join("")).toBe("Half an");
    // For example, a model that used all its space to think.
    await expect(answer([])).rejects.toHaveProperty("error.code", "too_long");
  });

  it("knows the error of the local engine for a text that is too long", async () => {
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error("Prompt has 40000 tokens; context size is 32768");
      },
    });
    await expect(run(model)).rejects.toHaveProperty("error.code", "too_long");
  });

  it.each([
    [401, "", "not_allowed"],
    [402, "", "limit"],
    [404, "No endpoints found that support tool use.", "no_tools"],
    [400, "maximum context length is 9 tokens, 5 of tool input", "too_long"],
    [400, "the input length exceeds the context length", "too_long"],
    [400, "Bad request", "failed"],
    [undefined, "", "network"],
  ])("maps the error %s %s to %s", async (statusCode, message, code) => {
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new APICallError({
          message: `${message} In: Ship it.`,
          statusCode,
          isRetryable: false,
          url: "",
          requestBodyValues: {},
          data: { error: { type: "wrong_request" } },
        });
      },
    });
    const error = await run(model).catch((error: unknown) => error);
    expect(error).toHaveProperty("error.code", code);
    // The error goes to the log, so it has no text of a note.
    expect((error as Error).message).toContain("wrong_request");
    expect(String((error as Error).stack)).not.toContain("Ship it.");
    expect(error).not.toHaveProperty("cause");
  });
});
