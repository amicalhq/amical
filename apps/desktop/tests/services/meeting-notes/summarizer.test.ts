import { describe, expect, it } from "vitest";
import type { NoteGenerationPartial } from "../../../src/db/schema";
import type {
  GenerateRequest,
  LanguageModelClient,
} from "../../../src/services/meeting-notes/language-model-client";
import {
  SUMMARY_BUDGETS,
  summarize,
  type SummarizeInput,
  type SummaryLine,
  type SummaryUnitKind,
} from "../../../src/services/meeting-notes/summarizer";

/** n tokens of the fake model: a token is a word. */
const words = (count: number, word = "ab") =>
  Array.from({ length: count }, () => word).join(" ");
const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length;

interface FakeClient extends LanguageModelClient {
  requests: GenerateRequest[];
}

/**
 * A model that counts words. It refuses a prompt above the input limit, as
 * a real model does. tokensPerWord: another tokenizer for the same text.
 */
function fakeClient(
  options: {
    modelId?: string;
    tokensPerWord?: number;
    partWords?: number;
    summary?: string;
  } = {},
): FakeClient {
  const {
    modelId = "model-a",
    tokensPerWord = 1,
    partWords = 20,
    summary = "TITLE: Design sync\n\nThe team met.\n\n## Decisions\n\n* Ship it.",
  } = options;
  const countTokens = async (text: string) => countWords(text) * tokensPerWord;
  const requests: GenerateRequest[] = [];
  return {
    modelId,
    local: true,
    context: "small",
    requests,
    countTokens,
    generate: async (request) => {
      const tokens = await countTokens(`${request.system}\n${request.user}`);
      if (tokens > SUMMARY_BUDGETS.small.inputTokens) {
        throw new Error(`Prompt has ${tokens} tokens`);
      }
      requests.push(request);
      const index = requests.length;
      const text = request.system.startsWith("You write the summary")
        ? summary
        : `- part${index} ${words(partWords)}`;
      return {
        text,
        stopReason: "stop",
        inputTokens: tokens,
        outputTokens: countWords(text),
      };
    },
  };
}

/** A transcript of one recording: count lines of wordsPerLine tokens each. */
const transcript = (
  count: number,
  wordsPerLine: number,
  recordingId = "rec_a",
): SummaryLine[] =>
  Array.from({ length: count }, (_, index) => ({
    recordingId,
    rev: 1,
    seq: index + 1,
    text: `line${index + 1} ${words(wordsPerLine - 1)}`,
  }));

async function run(input: Partial<SummarizeInput> & { client: FakeClient }) {
  const saved: NoteGenerationPartial[][] = [];
  const kinds: SummaryUnitKind[] = [];
  const progress: [number, number][] = [];
  const result = await summarize({
    lines: [],
    notes: "",
    language: "auto",
    partials: [],
    sameModel: true,
    shouldStop: () => false,
    onPartials: (partials) => saved.push(partials),
    onProgress: (part, parts) => progress.push([part, parts]),
    onCall: ({ kind }) => kinds.push(kind),
    ...input,
  });
  return { result, kinds, progress, partials: saved.at(-1) ?? [] };
}

const isTranscriptPart = ({ range }: NoteGenerationPartial) =>
  range !== "notes" && "recordingId" in range;

describe("summarize", () => {
  it("writes the summary in one call when the input fits the model", async () => {
    const client = fakeClient();
    const { result, kinds, progress } = await run({
      client,
      lines: transcript(50, 20),
      notes: "Ask Priya about step 3.",
      language: "ja",
    });

    expect(kinds).toEqual(["single"]);
    expect(progress).toEqual([[1, 1]]);
    expect(result).toEqual({
      status: "done",
      content: "The team met.\n\n## Decisions\n\n* Ship it.",
      suggestedTitle: "Design sync",
    });
    const [request] = client.requests;
    expect(request!.system).toContain("in Japanese (ja)");
    expect(request!.user).toContain("Ask Priya about step 3.");
    expect(request!.user).toContain("line50");
  });

  it("is an error when the model writes a title and no text", async () => {
    const client = fakeClient({ summary: "TITLE: Design sync\n\n" });
    await expect(run({ client, lines: transcript(5, 5) })).rejects.toThrow();
  });

  it("writes notes of each part of a long transcript, and the summary from them", async () => {
    const client = fakeClient();
    const lines = transcript(600, 30);
    const { result, kinds, partials, progress } = await run({ client, lines });

    expect(result.status).toBe("done");
    const maps = kinds.filter((kind) => kind === "map").length;
    expect(maps).toBeGreaterThanOrEqual(4);
    expect(kinds).toEqual([...new Array(maps).fill("map"), "reduce"]);
    expect(progress.at(-1)).toEqual([maps + 1, maps + 1]);
    // The parts have each line of the transcript once, in order.
    expect(partials).toHaveLength(maps);
    let nextSeq = 1;
    for (const { range } of partials) {
      expect(range).toMatchObject({ recordingId: "rec_a", rev: 1 });
      const { fromSeq, toSeq } = range as { fromSeq: number; toSeq: number };
      expect(fromSeq).toBe(nextSeq);
      nextSeq = toSeq + 1;
    }
    expect(nextSeq).toBe(601);
    // The last call reads the notes of the parts, not the transcript.
    const final = client.requests.at(-1)!;
    expect(final.user).toContain(`part${maps}`);
    expect(final.user).not.toContain("line1 ");
  });

  it("goes on after a stop with the parts that are written, and cuts the rest again for another model", async () => {
    const lines = transcript(600, 30);
    const first = await run({ client: fakeClient(), lines });
    // The run stopped before its last two parts.
    const kept = first.partials.slice(0, -2);
    const lastKept = kept.at(-1)!.range as { toSeq: number };

    const same = fakeClient();
    const resumed = await run({ client: same, lines, partials: kept });
    expect(resumed.kinds).toEqual(["map", "map", "reduce"]);
    expect(same.requests[0]!.user).toContain(`line${lastKept.toSeq + 1} `);
    expect(same.requests[0]!.user).not.toContain(`line${lastKept.toSeq} `);
    expect(resumed.partials.map(({ range }) => range)).toEqual(
      first.partials.map(({ range }) => range),
    );

    // A model that needs two tokens per word: the parts must be smaller.
    const other = fakeClient({ modelId: "model-b", tokensPerWord: 2 });
    const switched = await run({
      client: other,
      lines,
      partials: kept,
      sameModel: false,
    });
    expect(switched.result.status).toBe("done");
    expect(switched.kinds.filter((kind) => kind === "map")).toHaveLength(4);
    // The kept parts are read again by no call, and no line is left out.
    const mapped = other.requests.slice(0, 4).map(({ user }) => user);
    expect(mapped.join("\n")).not.toContain(`line${lastKept.toSeq} `);
    expect(mapped[0]).toContain(`line${lastKept.toSeq + 1} `);
    expect(mapped[3]).toContain("line600 ");
    const ranges = switched.partials
      .filter(isTranscriptPart)
      .map(({ range }) => range as { fromSeq: number; toSeq: number })
      .sort((a, b) => a.fromSeq - b.fromSeq);
    expect(ranges.map(({ fromSeq }) => fromSeq)).toEqual([
      1,
      ...ranges.slice(0, -1).map(({ toSeq }) => toSeq + 1),
    ]);
    expect(ranges.at(-1)!.toSeq).toBe(600);
  });

  it("uses shorter notes of the parts from before only with the same model", async () => {
    // Notes of three parts that do not fit one call together.
    const lines = transcript(3, 10);
    const stored: NoteGenerationPartial[] = [
      ...lines.map(({ recordingId, rev, seq }) => ({
        range: { recordingId, rev, fromSeq: seq, toSeq: seq },
        text: `partnotes${seq} ${words(2500)}`,
      })),
      { range: { reduceOf: [0, 1] }, text: "MERGED BEFORE" },
    ];
    // The transcript is small, but the notes of the user leave no room.
    const notes = words(1400);
    const tight = { lines: transcript(3, 1500), notes, partials: stored };

    const same = fakeClient();
    const resumed = await run({ client: same, ...tight });
    expect(resumed.kinds).toEqual(["reduce"]);
    expect(same.requests[0]!.user).toContain("MERGED BEFORE");
    expect(same.requests[0]!.user).toContain("partnotes3");

    const other = fakeClient();
    const switched = await run({ client: other, ...tight, sameModel: false });
    expect(switched.kinds).toEqual(["reduce", "reduce"]);
    expect(other.requests[0]!.user).toContain("partnotes1");
    expect(other.requests[1]!.user).not.toContain("MERGED BEFORE");
  });

  it("sends no prompt above the limit of the model: a line that is too long fails the run with no call", async () => {
    const client = fakeClient();
    const { result } = await run({
      client,
      lines: [...transcript(10, 30), ...transcript(1, 6000, "rec_b")],
    });
    expect(result).toEqual({ status: "failed", code: "context_overflow" });
    expect(client.requests).toEqual([]);
  });

  it("makes a digest of long notes of the user first, and keeps it for a later run", async () => {
    const client = fakeClient();
    const notes = Array.from(
      { length: 400 },
      (_, index) => `note${index + 1} ${words(19)}`,
    ).join("\n");
    const { result, kinds, partials } = await run({
      client,
      lines: transcript(50, 20),
      notes,
    });

    expect(result.status).toBe("done");
    expect(kinds).toEqual(["notes digest", "notes digest", "single"]);
    expect(client.requests[0]!.user).toContain("note1 ");
    expect(client.requests[1]!.user).toContain("note400 ");
    const final = client.requests[2]!.user;
    expect(final).toContain("part1");
    expect(final).toContain("part2");
    expect(final).not.toContain("note1 ");
    expect(partials).toEqual([
      { range: "notes", text: expect.stringContaining("part1") },
    ]);

    const again = fakeClient();
    const second = await run({
      client: again,
      lines: transcript(50, 20),
      notes,
      partials,
    });
    expect(second.kinds).toEqual(["single"]);
  });

  it("stops at the border of a unit, and drops the unit that ran", async () => {
    const client = fakeClient();
    let stop = false;
    const first = client.generate;
    client.generate = async (request) => {
      stop = true;
      return first(request);
    };
    const { result, partials } = await run({
      client,
      lines: transcript(600, 30),
      shouldStop: () => stop,
    });
    expect(result).toEqual({ status: "stopped" });
    expect(client.requests).toHaveLength(1);
    expect(partials).toEqual([]);
  });
});
