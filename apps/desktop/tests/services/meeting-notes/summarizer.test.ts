import { describe, expect, it } from "vite-plus/test";
import {
  isContextOverflow,
  type GenerateRequest,
  type GenerateResult,
} from "../../../src/services/meeting-notes/language-model-client";
import { summarize } from "../../../src/services/meeting-notes/summarizer";

async function run(answer: Partial<GenerateResult>) {
  const requests: GenerateRequest[] = [];
  const generate = async (request: GenerateRequest) => {
    requests.push(request);
    return {
      text: "TITLE: Design sync\n\nThe team met.\n\n## Decisions\n\n* Ship it.",
      stopReason: "stop" as const,
      inputTokens: 1,
      outputTokens: 1,
      ...answer,
    };
  };
  const summary = await summarize(
    { generate },
    {
      transcript: Array.from({ length: 5000 }, (_, i) => `line${i}`).join("\n"),
      notes: "Ask Priya about step 3.",
      language: "ja",
    },
  );
  return { summary, requests };
}

describe("summarize", () => {
  it("gives the model all the text in one call", async () => {
    const { summary, requests } = await run({});
    expect(summary).toMatchObject({
      content: "The team met.\n\n## Decisions\n\n* Ship it.",
      suggestedTitle: "Design sync",
    });
    expect(requests).toHaveLength(1);
    const { system, user } = requests[0]!;
    expect(system).toContain("in Japanese (ja)");
    expect(user).toContain("Ask Priya about step 3.");
    expect(user).toContain("line0\n");
    expect(user).toContain("line4999\n");
  });

  it("is an error when the summary is cut or has no text", async () => {
    const cut = await run({ stopReason: "length" }).catch((error) => error);
    expect(isContextOverflow(cut)).toBe(true);
    await expect(run({ text: "TITLE: Design sync\n\n" })).rejects.toThrow();
  });
});
