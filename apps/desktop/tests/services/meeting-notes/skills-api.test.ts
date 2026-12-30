import { Effect } from "effect";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { SkillsApi } from "../../../src/services/meeting-notes/skills-api";

const REQUEST = {
  generationId: "0b6f7a52-5d0e-4a8e-9a43-5f7c1d1b2a10",
  noteId: "nt_a",
  language: "auto",
};
const RUN = {
  generationId: REQUEST.generationId,
  noteId: "nt_a",
  skillId: "summary",
  language: "auto",
  status: "running",
  retryAfterMs: 5000,
  error: null,
  body: null,
  suggestedTitle: null,
  newerField: true,
};

describe("skills api", () => {
  const refresh = vi.fn(() => Effect.void);
  let token: string | null = "token-a";
  let signedIn = false;
  const create = () =>
    new SkillsApi({
      auth: { token: () => Effect.succeed(token), refresh },
      isSignedIn: () => signedIn,
    }).run({
      accountId: "acct_a",
      skillId: "summary",
      request: REQUEST,
      signal: new AbortController().signal,
    });
  const answer = (status: number, body: unknown = {}) => {
    const fetch = vi.fn(async () => Response.json(body, { status }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  beforeEach(() => vi.stubEnv("CORE_API_URL", "https://core.test"));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    token = "token-a";
    signedIn = false;
  });

  it("posts the request to core with the token of the user", async () => {
    const fetch = answer(202, RUN);
    expect(await create()).toMatchObject({
      kind: "run",
      run: { status: "running", retryAfterMs: 5000 },
    });
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://core.test/apps/v1/skills/summary/run");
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

  it("sends nothing without a token", async () => {
    const fetch = answer(200, RUN);
    token = null;
    expect((await create()).kind).toBe("unavailable");
    // Signed in, but the token cannot be read now.
    signedIn = true;
    expect((await create()).kind).toBe("retry");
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
