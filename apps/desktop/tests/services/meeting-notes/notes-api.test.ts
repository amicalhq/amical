import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { NotesApi } from "../../../src/services/meeting-notes/notes-api";

const REQUEST = {
  generationId: "0b6f7a52-5d0e-4a8e-9a43-5f7c1d1b2a10",
  skillId: "summary",
  language: "auto",
};
const RUN = {
  generationId: REQUEST.generationId,
  noteId: "nt_a",
  skillId: "summary",
  language: "auto",
  origin: "user",
  triggerRecordingId: null,
  status: "running",
  seq: 1,
  readyAtMs: null,
  error: null,
  recordingIds: [],
  body: null,
  suggestedTitle: null,
  newerField: true,
};

describe("notes api", () => {
  const refresh = vi.fn(() => Effect.void);
  let token: string | null = "token-a";
  let signedIn = false;
  const api = (endpoint = "https://notes.example") =>
    new NotesApi({
      endpoint: () => endpoint,
      auth: { token: () => Effect.succeed(token), refresh },
      isSignedIn: () => signedIn,
    });
  const answer = (status: number, body: unknown = {}) => {
    const fetch = vi.fn(async () => Response.json(body, { status }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  const create = () =>
    api().createGeneration(
      "acct_a",
      "nt_a",
      REQUEST,
      new AbortController().signal,
    );
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    token = "token-a";
    signedIn = false;
  });

  it("posts the request to the notes host with the token of the user", async () => {
    const fetch = answer(202, RUN);
    expect(await create()).toMatchObject({
      kind: "run",
      generation: { status: "running" },
    });
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(
      "https://notes.example/apps/v1/notes/nt_a/generations",
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual(REQUEST);
    expect(init.headers).toMatchObject({ Authorization: "Bearer token-a" });
  });

  it.each([
    [500, "retry"],
    [429, "retry"],
    [404, "gone"],
    [400, "refused"],
    [409, "refused"],
  ] as const)("maps %i to %s", async (status, kind) => {
    answer(status);
    expect((await create()).kind).toBe(kind);
  });

  it("refreshes the token after 401", async () => {
    answer(401);
    expect((await create()).kind).toBe("retry");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("sends nothing without a token or a host", async () => {
    const fetch = answer(200, RUN);
    token = null;
    expect((await create()).kind).toBe("unavailable");
    // Signed in, but the token cannot be read now.
    signedIn = true;
    expect((await create()).kind).toBe("retry");
    token = "token-a";
    expect(
      (
        await api("").createGeneration(
          "acct_a",
          "nt_a",
          REQUEST,
          new AbortController().signal,
        )
      ).kind,
    ).toBe("unavailable");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retries when the answer is cut off", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"generationId":', { status: 200 })),
    );
    expect((await create()).kind).toBe("retry");
  });

  it("refuses an answer of another form", async () => {
    answer(200, { status: "ready" });
    expect((await create()).kind).toBe("refused");
  });

  it("retries after a network error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    expect((await create()).kind).toBe("retry");
  });
});
