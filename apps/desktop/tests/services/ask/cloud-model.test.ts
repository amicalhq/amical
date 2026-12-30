import type { AskToolOutput } from "@amical/api-contracts/apps/v1";
import { Effect } from "effect";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import type { AskQuestion } from "../../../src/services/ask/ask-model";
import { cloudAskModel } from "../../../src/services/ask/cloud-model";

const QUESTION: AskQuestion = {
  chatId: "0b6f7a52-5d0e-4a8e-9a43-5f7c1d1b2a10",
  answerId: "0b6f7a52-5d0e-4a8e-9a43-5f7c1d1b2a11",
  timeZone: "Asia/Tokyo",
  history: [],
  question: "Hello",
  notes: [],
};

describe("cloud ask model", () => {
  const refresh = vi.fn(() => Effect.void);
  const runTool = vi.fn(async (): Promise<AskToolOutput> => ({
    notes: [],
    hasMore: false,
  }));
  let token: string | null = "token-a";
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    token = "token-a";
  });

  const events = (...list: object[]) =>
    new Response(
      list.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
      { headers: { "Content-Type": "text/event-stream" } },
    );
  const answer = (...responses: Response[]) => {
    const fetch = vi.fn(async (_url: URL, _init: RequestInit) =>
      responses.shift()!,
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  beforeEach(() => vi.stubEnv("CORE_API_URL", "https://core.test"));
  const run = (question = QUESTION) =>
    Array.fromAsync(
      cloudAskModel({
        auth: { token: () => Effect.succeed(token), refresh },
        accountId: "acct_a",
      })(question, { runTool, signal: new AbortController().signal }),
    );

  it("runs the tools that the server asks for, and sends the results", async () => {
    const calls = [
      { callId: "a", name: "search_notes", input: { query: "x" } },
      { callId: "b", name: "get_note", input: { noteId: "y" } },
    ];
    const fetch = answer(
      events(
        { type: "ping" },
        { type: "text", text: "Hel", newerField: 1 },
        { type: "newer-event" },
        { type: "tool_calls", calls, state: "S1" },
      ),
      events(
        { type: "activity", name: "Google Calendar" },
        { type: "text", text: "lo" },
        { type: "done", sources: [{ noteId: "x" }] },
      ),
    );

    expect(await run()).toEqual([
      { type: "text", text: "Hel" },
      { type: "activity", name: "Google Calendar" },
      { type: "text", text: "lo" },
      { type: "done", sources: [{ noteId: "x" }] },
    ]);
    expect(runTool.mock.calls).toEqual(
      calls.map(({ name, input }) => [name, input]),
    );
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe("https://core.test/apps/v1/ask");
    expect(init.headers).toMatchObject({ Authorization: "Bearer token-a" });
    const output = { notes: [], hasMore: false };
    const results = calls.map(({ callId }) => ({ callId, output }));
    expect(
      fetch.mock.calls.map(([, { body }]) => JSON.parse(String(body))),
    ).toEqual([
      { ...QUESTION, rounds: [] },
      { ...QUESTION, rounds: [{ state: "S1", results }] },
    ]);
  });

  it("cuts the texts to what one request can hold", async () => {
    const note = {
      noteId: "nt_a",
      title: "Sync",
      createdAt: "2026-12-22T01:00:00.000Z",
      typedText: "t".repeat(200_000),
      summary: "s".repeat(1000),
      transcripts: [
        { startedAt: "2026-12-22T01:00:00.000Z", text: "w".repeat(200_000) },
      ],
      truncated: false,
    };
    const said = (text: string) => ({ role: "user" as const, text });
    const passage = "p".repeat(10);
    const found = { noteId: "nt_b", title: "", createdAt: note.createdAt };
    runTool
      .mockResolvedValueOnce({ note })
      .mockResolvedValueOnce({ note })
      .mockResolvedValueOnce({
        notes: [{ ...found, passage }],
        hasMore: false,
      });
    const call = (callId: string) => ({ callId, name: "a tool", input: {} });
    const fetch = answer(
      events({
        type: "tool_calls",
        calls: ["a", "b", "c"].map(call),
        state: "S",
      }),
      events({ type: "done", sources: [] }),
    );
    await run({
      ...QUESTION,
      history: [said("old"), said("m".repeat(299_999)), said("n")],
      notes: [note],
    });

    const { history, notes, rounds } = JSON.parse(
      String(fetch.mock.calls[1][1].body),
    );
    expect(history.map(({ text }: { text: string }) => text.length)).toEqual([
      299_999, 1,
    ]);
    const sizes = (value: typeof note) => [
      value.summary.length,
      value.typedText.length,
      value.transcripts[0].text.length,
      value.truncated,
    ];
    const cut = [1000, 200_000, 99_000, true];
    expect(sizes(notes[0])).toEqual(cut);
    const [first, second, search] = rounds[0].results;
    expect(sizes(first.output.note)).toEqual(cut);
    expect(sizes(second.output.note)).toEqual([0, 0, 0, true]);
    expect(search.output.notes[0].passage).toBe("");
  });

  it("gets a new token once when the server refuses the old one", async () => {
    const done = { type: "done", sources: [] };
    answer(new Response(null, { status: 401 }), events(done));
    expect(await run()).toEqual([done]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("fails with the error of the server", async () => {
    const localizedMessage = { locale: "de", message: "Nicht jetzt." };
    const error = { code: "NEWER_CODE", message: "Not now", localizedMessage };
    const saved = { code: "NEWER_CODE", localizedMessage };
    answer(events({ type: "error", error }));
    await expect(run()).rejects.toHaveProperty("error", saved);
    answer(Response.json({ error }, { status: 429 }));
    await expect(run()).rejects.toHaveProperty("error", saved);
  });

  it("fails when there is no answer of the server, or no end of it", async () => {
    const network = { code: "network" };
    answer(new Response("<html>", { status: 502 }));
    await expect(run()).rejects.toHaveProperty("error", network);
    answer(events({ type: "text", text: "Hel" }));
    await expect(run()).rejects.toHaveProperty("error", network);
    token = null;
    await expect(run()).rejects.toHaveProperty("error", network);
  });

  it("fails after a minute of silence, not while the server pings", async () => {
    vi.useFakeTimers();
    let stream!: ReadableStreamDefaultController;
    vi.stubGlobal("fetch", async (_url: URL, { signal }: RequestInit) => {
      signal!.addEventListener("abort", () => stream.error(signal!.reason));
      return new Response(
        new ReadableStream({
          start: (controller) => void (stream = controller),
        }),
      );
    });
    const end = vi.fn();
    run().catch(end);
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(50_000);
      stream.enqueue(new TextEncoder().encode('data: {"type":"ping"}\n\n'));
    }
    await vi.advanceTimersByTimeAsync(50_000);
    expect(end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(end.mock.lastCall?.[0]).toHaveProperty("error.code", "network");
  });
});
