import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { Effect, Fiber } from "effect";

import {
  NOTE_SYNC_LIMITS,
  NotePayloadSchema,
} from "@amical/api-contracts/apps/v1";
import {
  SettingsSyncPullRequestSchema,
  SettingsSyncPullCollectionRequestSchema,
  SettingsSyncPushRequestSchema,
} from "../../src/types/settings-sync";
import type { AuthService } from "../../src/services/auth-service";
import { SettingsSyncClient } from "../../src/services/settings-sync-client";
import { SettingsSyncContractFailure } from "../../src/services/settings-sync-errors";
import {
  AuthenticationRequired,
  CloudHttpFailure,
  CloudNetworkFailure,
  settleExit,
} from "../../src/types/errors";

const SYNC_ID = "11111111-1111-4111-8111-111111111111";
const runClient = <A>(effect: Effect.Effect<A, unknown>): Promise<A> =>
  Effect.runPromiseExit(effect).then(settleExit);

describe("SettingsSyncClient", () => {
  let client: SettingsSyncClient;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    process.env.CORE_API_URL = "https://core.test";
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    client = new SettingsSyncClient({
      getIdToken: vi.fn(() => Effect.succeed("id-token")),
    } as unknown as AuthService);
  });

  afterEach(() => {
    delete process.env.CORE_API_URL;
    vi.unstubAllGlobals();
  });

  it("enforces note payload size, Unicode and scope", () => {
    const payload = {
      schemaVersion: 1,
      title: "",
      icon: null,
      body: { format: "markdown", content: "" },
      createdAtMs: 0,
      updatedAtMs: 0,
    };
    const freeBytes =
      NOTE_SYNC_LIMITS.maxPayloadBytes -
      Buffer.byteLength(JSON.stringify(payload));
    payload.body.content = "x".repeat(freeBytes);
    expect(NotePayloadSchema.safeParse(payload).success).toBe(true);
    expect(
      NotePayloadSchema.safeParse({ ...payload, title: "x" }).success,
    ).toBe(false);
    expect(
      NotePayloadSchema.safeParse({
        ...payload,
        body: { format: "markdown", content: "\u0000" },
      }).success,
    ).toBe(false);
    expect(
      NotePayloadSchema.safeParse({
        ...payload,
        body: { format: "markdown", content: "\ud800" },
      }).success,
    ).toBe(false);
    const mutation = {
      collection: "note",
      scopeType: "user",
      scopeId: "user-1",
      syncId: SYNC_ID,
      expectedSyncVersion: null,
      payload: null,
    };
    expect(
      SettingsSyncPushRequestSchema.safeParse({
        mutations: [{ ...mutation, scopeType: "org" }],
      }).success,
    ).toBe(false);
    expect(
      SettingsSyncPullRequestSchema.safeParse({
        scopeType: "org",
        scopeId: "org-1",
        collections: [{ collection: "note", cursor: 0, limit: 20 }],
      }).success,
    ).toBe(false);
  });

  it("discovers note limits and requests a bounded note page", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        scopes: [
          {
            scopeType: "user",
            scopeId: "user-1",
            role: null,
            canWrite: true,
            latestSyncVersion: 0,
          },
        ],
        capabilities: {
          collections: ["vocabulary", "snippet", "note", "note_v2", "future"],
          maxPushBatch: 100,
          maxPushBytes: 524288,
          defaultPullLimit: 200,
          maxPullLimit: 500,
          maxPullBytes: 524288,
          oneScopePerPush: true,
          note: {
            scopeType: "user",
            maxPayloadBytes: 65536,
            maxPushBatch: 2,
            maxPullLimit: 10,
          },
          // The server can raise a limit after this version of the app.
          note_v2: {
            format: 1,
            maxPayloadBytes: 1048576,
            maxPushBatch: 4,
            maxPullLimit: 40,
          },
        },
      }),
    });
    const capabilities = await runClient(client.bootstrap("user-1"));
    expect(capabilities.collections).toEqual([
      "vocabulary",
      "snippet",
      "note",
      "note_v2",
    ]);
    expect(capabilities.itemLimits?.note_v2).toMatchObject({
      maxPayloadBytes: 1048576,
      maxPushBatch: 4,
      maxPullLimit: 40,
    });
    expect(capabilities.itemLimits?.note).toMatchObject({
      maxPayloadBytes: 65536,
      maxPushBatch: 2,
      maxPullLimit: 10,
    });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        scopeType: "user",
        scopeId: "user-1",
        collections: [
          { collection: "note", cursor: 0, hasMore: false, items: [] },
        ],
      }),
    });
    await runClient(
      client.pull(
        "user",
        "user-1",
        [{ collection: "note", cursor: 0 }],
        200,
        capabilities.itemLimits,
      ),
    );
    const url = fetchMock.mock.calls[1][0] as URL;
    expect(JSON.parse(url.searchParams.get("collections")!)).toEqual([
      { collection: "note", cursor: 0, limit: 10 },
    ]);
  });

  it("validates bootstrap and sends the current bearer token", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        scopes: [
          {
            scopeType: "user",
            scopeId: "user-1",
            role: null,
            canWrite: true,
            latestSyncVersion: 0,
            displayName: "User",
          },
        ],
        capabilities: {
          collections: ["vocabulary", "snippet", "notes"],
          maxPushBatch: 100,
          maxPushBytes: 524288,
          defaultPullLimit: 600,
          maxPullLimit: 500,
          maxPullBytes: 524288,
          oneScopePerPush: true,
          supportsDeltaCompression: false,
        },
        protocolVersion: 1,
      }),
    });

    await expect(runClient(client.bootstrap("user-1"))).resolves.toEqual({
      scopes: [
        {
          scopeType: "user",
          scopeId: "user-1",
          role: null,
          canWrite: true,
          latestSyncVersion: 0,
        },
      ],
      collections: ["vocabulary", "snippet"],
      itemLimits: {},
      maxPushBatch: 100,
      maxPushBytes: 524288,
      pullLimit: 500,
    });

    const [url, init] = fetchMock.mock.calls[0] as [
      URL,
      { headers: Record<string, string> },
    ];
    expect(url.toString()).toBe("https://core.test/apps/v1/sync/bootstrap");
    expect(init.headers.Authorization).toBe("Bearer id-token");
  });

  it("returns the active organization scope and advertised write capability", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        scopes: [
          {
            scopeType: "user",
            scopeId: "user-1",
            role: null,
            canWrite: true,
            latestSyncVersion: 7,
          },
          {
            scopeType: "org",
            scopeId: "org-1",
            role: "member",
            canWrite: false,
            latestSyncVersion: 12,
          },
        ],
        capabilities: {
          collections: ["vocabulary", "snippet"],
          maxPushBatch: 100,
          maxPushBytes: 524288,
          defaultPullLimit: 200,
          maxPullLimit: 500,
          maxPullBytes: 524288,
          oneScopePerPush: true,
        },
      }),
    });

    await expect(runClient(client.bootstrap("user-1"))).resolves.toMatchObject({
      scopes: [
        expect.objectContaining({ scopeType: "user", scopeId: "user-1" }),
        expect.objectContaining({
          scopeType: "org",
          scopeId: "org-1",
          canWrite: false,
        }),
      ],
    });
  });

  it("validates request shape without imposing advertised operation limits", () => {
    expect(
      SettingsSyncPullCollectionRequestSchema.safeParse({
        collection: "vocabulary",
        cursor: 0,
        limit: 501,
      }).success,
    ).toBe(true);

    for (const limit of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        SettingsSyncPullCollectionRequestSchema.safeParse({
          collection: "vocabulary",
          cursor: 0,
          limit,
        }).success,
      ).toBe(false);
    }

    const mutation = {
      collection: "vocabulary" as const,
      scopeType: "user" as const,
      scopeId: "user-1",
      syncId: SYNC_ID,
      expectedSyncVersion: null,
      payload: { word: "Amical", replacement: null },
    };
    expect(
      SettingsSyncPushRequestSchema.safeParse({
        mutations: Array.from({ length: 101 }, () => mutation),
      }).success,
    ).toBe(true);
    expect(
      SettingsSyncPushRequestSchema.safeParse({
        mutations: Array(4).fill({
          ...mutation,
          collection: "note",
          payload: null,
        }),
      }).success,
    ).toBe(true);
  });

  it("rejects a malformed pull before returning any items", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        scopeType: "user",
        scopeId: "user-1",
        collections: [
          {
            collection: "vocabulary",
            items: [
              {
                collection: "vocabulary",
                syncId: SYNC_ID,
                syncVersion: 2,
                payload: { word: "later", replacement: null },
              },
              {
                collection: "vocabulary",
                syncId: "22222222-2222-4222-8222-222222222222",
                syncVersion: 1,
                payload: { word: "out-of-order", replacement: null },
              },
            ],
            cursor: 2,
            hasMore: false,
          },
        ],
      }),
    });

    await expect(
      runClient(
        client.pull(
          "user",
          "user-1",
          [{ collection: "vocabulary", cursor: 0 }],
          200,
        ),
      ),
    ).rejects.toThrow("strictly cursor ordered");
  });

  it("sends and validates independent cursors for both collections", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        scopeType: "user",
        scopeId: "user-1",
        collections: [
          {
            collection: "vocabulary",
            items: [
              {
                collection: "vocabulary",
                syncId: SYNC_ID,
                syncVersion: 8,
                payload: { word: "Amical", replacement: null },
                etag: "vocabulary-8",
              },
            ],
            cursor: 8,
            hasMore: false,
            pageBytes: 128,
          },
          {
            collection: "snippet",
            items: [],
            cursor: 3,
            hasMore: false,
          },
        ],
        serverTime: "2026-07-25T00:00:00.000Z",
      }),
    });

    await expect(
      runClient(
        client.pull(
          "user",
          "user-1",
          [
            { collection: "vocabulary", cursor: 7 },
            { collection: "snippet", cursor: 3 },
          ],
          200,
        ),
      ),
    ).resolves.toEqual({
      collections: [
        {
          collection: "vocabulary",
          items: [
            {
              collection: "vocabulary",
              syncId: SYNC_ID,
              syncVersion: 8,
              payload: { word: "Amical", replacement: null },
            },
          ],
          cursor: 8,
          hasMore: false,
        },
        {
          collection: "snippet",
          items: [],
          cursor: 3,
          hasMore: false,
        },
      ],
    });

    const [url] = fetchMock.mock.calls[0] as [URL];
    expect(JSON.parse(url.searchParams.get("collections")!)).toEqual([
      { collection: "vocabulary", cursor: 7, limit: 200 },
      { collection: "snippet", cursor: 3, limit: 200 },
    ]);
    expect(url.searchParams.has("cursor")).toBe(false);
  });

  it("rejects unrequested pull collection blocks", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        scopeType: "user",
        scopeId: "user-1",
        collections: [
          {
            collection: "snippet",
            items: [],
            cursor: 0,
            hasMore: false,
          },
        ],
      }),
    });

    await expect(
      runClient(
        client.pull(
          "user",
          "user-1",
          [{ collection: "vocabulary", cursor: 0 }],
          200,
        ),
      ),
    ).rejects.toThrow("omitted a collection");
  });

  it("rejects an empty pull that advances the cursor", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        scopeType: "user",
        scopeId: "user-1",
        collections: [
          {
            collection: "vocabulary",
            items: [],
            cursor: 2,
            hasMore: false,
          },
        ],
      }),
    });

    await expect(
      runClient(
        client.pull(
          "user",
          "user-1",
          [{ collection: "vocabulary", cursor: 1 }],
          200,
        ),
      ),
    ).rejects.toThrow("does not match the last item");
  });

  it("accepts a collection without items only if another one has items", async () => {
    const cursors = [
      { collection: "vocabulary" as const, cursor: 0 },
      { collection: "snippet" as const, cursor: 0 },
    ];
    const pull = (items: unknown[]) => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          scopeType: "user",
          scopeId: "user-1",
          collections: [
            {
              collection: "vocabulary",
              items,
              cursor: items.length,
              hasMore: false,
            },
            { collection: "snippet", items: [], cursor: 0, hasMore: true },
          ],
        }),
      });
      return runClient(client.pull("user", "user-1", cursors, 200));
    };

    const page = await pull([
      {
        collection: "vocabulary",
        syncId: SYNC_ID,
        syncVersion: 1,
        payload: { word: "Amical", replacement: null },
      },
    ]);
    expect(page.collections[1]).toEqual({
      collection: "snippet",
      items: [],
      cursor: 0,
      hasMore: true,
    });
    await expect(pull([])).rejects.toThrow("cannot make cursor progress");
  });

  it("applies the cloud default for an omitted vocabulary replacement", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        scopeType: "user",
        scopeId: "user-1",
        collections: [
          {
            collection: "vocabulary",
            items: [
              {
                collection: "vocabulary",
                syncId: SYNC_ID,
                syncVersion: 1,
                payload: { word: "Amical" },
              },
            ],
            cursor: 1,
            hasMore: false,
          },
        ],
      }),
    });

    await expect(
      runClient(
        client.pull(
          "user",
          "user-1",
          [{ collection: "vocabulary", cursor: 0 }],
          200,
        ),
      ),
    ).resolves.toEqual({
      collections: [
        {
          collection: "vocabulary",
          items: [
            {
              collection: "vocabulary",
              syncId: SYNC_ID,
              syncVersion: 1,
              payload: { word: "Amical", replacement: null },
            },
          ],
          cursor: 1,
          hasMore: false,
        },
      ],
    });
  });

  it("rejects a partial push response as a possible lost acknowledgement", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ results: [] }),
    });

    await expect(
      runClient(
        client.push([
          {
            collection: "vocabulary",
            scopeType: "user",
            scopeId: "user-1",
            syncId: SYNC_ID,
            expectedSyncVersion: null,
            payload: { word: "Amical", replacement: null },
          },
        ]),
      ),
    ).rejects.toThrow("result count");
  });

  it("rejects positional identity mismatches before application", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          {
            status: "ok",
            syncId: "22222222-2222-4222-8222-222222222222",
            syncVersion: 1,
            applied: true,
          },
        ],
      }),
    });

    await expect(
      runClient(
        client.push([
          {
            collection: "snippet",
            scopeType: "user",
            scopeId: "user-1",
            syncId: SYNC_ID,
            expectedSyncVersion: null,
            payload: { trigger: "sig", content: "hello" },
          },
        ]),
      ),
    ).rejects.toThrow("identity");
  });

  it("rejects a conflict canonical from another collection", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          {
            status: "conflict",
            reason: "version_conflict",
            syncId: SYNC_ID,
            canonical: {
              collection: "vocabulary",
              syncId: SYNC_ID,
              syncVersion: 1,
              payload: { word: "wrong collection", replacement: null },
            },
          },
        ],
      }),
    });

    await expect(
      runClient(
        client.push([
          {
            collection: "snippet",
            scopeType: "user",
            scopeId: "user-1",
            syncId: SYNC_ID,
            expectedSyncVersion: null,
            payload: { trigger: "sig", content: "hello" },
          },
        ]),
      ),
    ).rejects.toThrow("collection does not match");
  });

  it("rejects a non-advancing version conflict", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          {
            status: "conflict",
            reason: "version_conflict",
            syncId: SYNC_ID,
            canonical: {
              collection: "snippet",
              syncId: SYNC_ID,
              syncVersion: 2,
              payload: { trigger: "sig", content: "server" },
              etag: "snippet-2",
            },
            serverTraceId: "trace-1",
          },
        ],
        protocolVersion: 1,
      }),
    });

    await expect(
      runClient(
        client.push([
          {
            collection: "snippet",
            scopeType: "user",
            scopeId: "user-1",
            syncId: SYNC_ID,
            expectedSyncVersion: 2,
            payload: { trigger: "sig", content: "local" },
          },
        ]),
      ),
    ).rejects.toThrow("non-conflicting version");
  });

  it("accepts a conflict with an older delete", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          {
            status: "conflict",
            reason: "version_conflict",
            syncId: SYNC_ID,
            canonical: {
              collection: "snippet",
              syncId: SYNC_ID,
              syncVersion: 1,
              payload: null,
              etag: "snippet-2",
            },
            serverTraceId: "trace-1",
          },
        ],
        protocolVersion: 1,
      }),
    });

    await expect(
      runClient(
        client.push([
          {
            collection: "snippet",
            scopeType: "user",
            scopeId: "user-1",
            syncId: SYNC_ID,
            expectedSyncVersion: 2,
            payload: { trigger: "sig", content: "local" },
          },
        ]),
      ),
    ).resolves.toMatchObject([
      { status: "conflict", canonical: { syncVersion: 1, payload: null } },
    ]);
  });

  it("surfaces HTTP status without changing durable state itself", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 });

    await expect(runClient(client.bootstrap("user-1"))).rejects.toEqual(
      expect.objectContaining<Partial<CloudHttpFailure>>({
        _tag: "CloudHttpFailure",
        meta: expect.objectContaining({ httpStatus: 503 }),
      }),
    );
  });

  it("uses the cloud error envelope and keeps authentication metadata", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "AUTH_REQUIRED",
            message: "Token expired",
            traceId: "trace-1",
            requestId: "request-1",
          },
        }),
        { status: 403 },
      ),
    );

    await expect(runClient(client.bootstrap("user-1"))).rejects.toMatchObject({
      _tag: "AuthenticationRequired",
      message: "Token expired",
      meta: {
        wireCode: "AUTH_REQUIRED",
        httpStatus: 403,
        traceId: "trace-1",
        requestId: "request-1",
      },
    } satisfies Partial<AuthenticationRequired>);
  });

  it("classifies a rejected fetch as a cloud network failure", async () => {
    const cause = new TypeError("offline");
    fetchMock.mockRejectedValue(cause);

    await expect(runClient(client.bootstrap("user-1"))).rejects.toEqual(
      new CloudNetworkFailure({ message: "offline", cause }),
    );
  });

  it("classifies an invalid success body as a response contract failure", async () => {
    const cause = new SyntaxError("invalid JSON");
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => Promise.reject(cause),
    });

    await expect(runClient(client.bootstrap("user-1"))).rejects.toEqual(
      new SettingsSyncContractFailure({
        message: "invalid JSON",
        operation: "bootstrap",
        phase: "response",
        cause,
      }),
    );
  });

  it("classifies a missing local token as authentication required", async () => {
    const tokenlessClient = new SettingsSyncClient({
      getIdToken: vi.fn(() => Effect.succeed(null)),
    } as unknown as AuthService);

    await expect(
      runClient(tokenlessClient.bootstrap("user-1")),
    ).rejects.toMatchObject({
      _tag: "AuthenticationRequired",
      meta: { httpStatus: 401 },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("aborts an in-flight request when its client effect is interrupted", async () => {
    let requestSignal: AbortSignal | undefined;
    fetchMock.mockImplementation(
      (_url: URL, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          requestSignal = init.signal as AbortSignal;
          requestSignal.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        }),
    );

    const fiber = Effect.runFork(client.bootstrap("user-1"));
    await vi.waitFor(() => expect(requestSignal).toBeDefined());
    await Effect.runPromise(Fiber.interrupt(fiber));

    expect(requestSignal?.aborted).toBe(true);
  });

  it("keeps the request signal cancellable while decoding the response", async () => {
    let requestSignal: AbortSignal | undefined;
    let decodingStarted = false;
    fetchMock.mockImplementation((_url: URL, init: RequestInit) => {
      requestSignal = init.signal as AbortSignal;
      return Promise.resolve({
        ok: true,
        json: () => {
          decodingStarted = true;
          return new Promise((_resolve, reject) => {
            requestSignal?.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          });
        },
      });
    });

    const fiber = Effect.runFork(client.bootstrap("user-1"));
    await vi.waitFor(() => expect(decodingStarted).toBe(true));
    await Effect.runPromise(Fiber.interrupt(fiber));

    expect(requestSignal?.aborted).toBe(true);
  });
});
