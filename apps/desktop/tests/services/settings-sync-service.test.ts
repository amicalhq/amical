import { EventEmitter } from "node:events";
import { BrowserWindow } from "electron";
import { Context, Effect, Fiber, Scheduler } from "effect";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import type { AuthState, AuthService } from "../../src/services/auth-service";
import { SettingsSyncService } from "../../src/services/settings-sync-service";
import { logger } from "../../src/main/logger";
import {
  type SyncBootstrap,
  type SyncPullPage,
} from "../../src/services/settings-sync-client";
import type { SyncPushMutation } from "../../src/types/settings-sync";
import {
  SettingsSyncDependencyFailure,
  SettingsSyncFlushFailed,
  type SettingsSyncClientError,
} from "../../src/services/settings-sync-errors";
import {
  AccessForbidden,
  AuthenticationRequired,
  CloudNetworkFailure,
  settleExit,
} from "../../src/types/errors";
import type { CanonicalSyncItem, PushSyncResult } from "../../src/db/sync";
import {
  notes,
  snippets,
  syncClientState,
  syncCollectionState,
  syncItemState,
  syncOutbox,
  syncScopeState,
  vocabulary,
} from "../../src/db/schema";
import {
  beginUserSyncSession,
  hasUnsyncedRows,
  pauseSyncSession,
  reconcileSyncScopes,
} from "../../src/db/sync";
import {
  bulkImportVocabulary,
  createOrganizationVocabularyWord,
  createVocabularyWord,
  updateVocabulary,
} from "../../src/db/vocabulary";
import { createNote } from "../../src/db/notes";
import { typeNote } from "../helpers/type-note";
import {
  createSnippet,
  deleteSnippet,
  updateSnippet,
} from "../../src/db/snippets";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { setTestDatabase } from "../setup";

const AUTH_STATE: AuthState = {
  isAuthenticated: true,
  idToken: "id-token",
  refreshToken: "refresh-token",
  accessToken: "access-token",
  expiresAt: Date.now() + 60_000,
  userInfo: { sub: "user-1" },
};

const USER_BOOTSTRAP_SCOPES = [
  {
    scopeType: "user" as const,
    scopeId: "user-1",
    role: null,
    canWrite: true,
    latestSyncVersion: 0,
  },
];

function organizationBootstrapScope(scopeId: string, canWrite: boolean) {
  return {
    scopeType: "org" as const,
    scopeId,
    role: canWrite ? "admin" : "member",
    canWrite,
    latestSyncVersion: 0,
  };
}

class FakeAuthService extends EventEmitter {
  state: AuthState | null = AUTH_STATE;
  beforeLogout: (() => Effect.Effect<void, unknown>) | null = null;

  getAuthState = vi.fn(
    (): Effect.Effect<AuthState | null, unknown> => Effect.succeed(this.state),
  );
  getIdToken = vi.fn(() => Effect.succeed(this.state?.idToken ?? null));
  refreshTokenIfNeeded = vi.fn(() => Effect.void);

  registerBeforeLogoutHandler(
    handler: () => Effect.Effect<void, unknown>,
  ): () => void {
    this.beforeLogout = handler;
    return () => {
      if (this.beforeLogout === handler) this.beforeLogout = null;
    };
  }

  async expireForTest(): Promise<void> {
    if (this.beforeLogout) await Effect.runPromise(this.beforeLogout());
    if (this.state)
      this.state = {
        ...this.state,
        isAuthenticated: false,
        idToken: null,
        accessToken: null,
        refreshToken: null,
        expiresAt: null,
      };
    this.emit("logged-out");
  }
}

class InMemorySyncClient {
  constructor(
    private readonly collections: Array<"vocabulary" | "snippet" | "note"> = [
      "vocabulary",
      "snippet",
    ],
    private readonly maxPushBatch = 100,
  ) {}

  readonly calls: string[] = [];
  readonly bootstrap = vi.fn(
    (): Effect.Effect<SyncBootstrap, SettingsSyncClientError> =>
      Effect.sync(() => {
        this.calls.push("bootstrap");
        return {
          scopes: USER_BOOTSTRAP_SCOPES,
          collections: this.collections,
          maxPushBatch: this.maxPushBatch,
          maxPushBytes: 524288,
          pullLimit: 200,
        };
      }),
  );
  readonly push = vi.fn(
    (
      mutations: SyncPushMutation[],
    ): Effect.Effect<PushSyncResult[], SettingsSyncClientError> =>
      Effect.sync(() => {
        this.calls.push("push");
        return mutations.map((mutation) => {
          const { collection, syncId, payload } = mutation;
          this.addItem({ collection, syncId, payload } as CanonicalSyncItem);
          return {
            status: "ok" as const,
            syncId: mutation.syncId,
            syncVersion: this.version,
            applied: true,
          };
        });
      }),
  );
  readonly pull = vi.fn(
    (
      _scopeType: "user" | "org",
      _scopeId: string,
      cursors: ReadonlyArray<{
        collection: "vocabulary" | "snippet" | "note";
        cursor: number;
      }>,
    ): Effect.Effect<SyncPullPage, SettingsSyncClientError> =>
      Effect.sync(() => {
        this.calls.push("pull");
        return {
          collections: cursors.map(({ collection, cursor }) => {
            const items = [...this.items.values()]
              .filter(
                (item) =>
                  item.collection === collection && item.syncVersion > cursor,
              )
              .sort((left, right) => left.syncVersion - right.syncVersion);
            return {
              collection,
              items,
              cursor: items.at(-1)?.syncVersion ?? cursor,
              hasMore: false,
            };
          }),
        };
      }),
  );

  private version = 0;
  private readonly items = new Map<string, CanonicalSyncItem>();

  addItem(item: Omit<CanonicalSyncItem, "syncVersion">): void {
    this.version += 1;
    this.items.set(item.syncId, {
      ...item,
      syncVersion: this.version,
    } as CanonicalSyncItem);
  }
}

// Let deferred work arm its timers through microtasks before advancing time.
function useFakeEffectTimers() {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
  });
  return Effect.runPromiseWith(
    Context.make(Scheduler.Scheduler, new Scheduler.MixedScheduler("sync")),
  );
}

describe("SettingsSyncService", () => {
  let testDb: TestDatabase;
  let service: SettingsSyncService | null;
  let auth: FakeAuthService;

  beforeEach(async () => {
    pauseSyncSession();
    testDb = await createTestDatabase();
    setTestDatabase(testDb.db);
    auth = new FakeAuthService();
    service = null;
  });

  afterEach(async () => {
    if (service) await Effect.runPromise(service.shutdown());
    pauseSyncSession();
    await testDb.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("flushes edits across scopes after the current request and token refresh", async () => {
    const run = useFakeEffectTimers();
    const client = new InMemorySyncClient(["vocabulary", "snippet", "note"]);
    const bootstrap: SyncBootstrap = {
      scopes: [
        ...USER_BOOTSTRAP_SCOPES,
        organizationBootstrapScope("org-1", true),
      ],
      collections: ["vocabulary", "snippet", "note"],
      maxPushBatch: 100,
      maxPushBytes: 524288,
      pullLimit: 200,
    };
    let releasePull!: () => void;
    client.bootstrap.mockImplementation(() =>
      Effect.suspend(() => {
        if (client.bootstrap.mock.calls.length === 2)
          return Effect.fail(
            new AuthenticationRequired({ message: "Expired token" }),
          );
        if (client.bootstrap.mock.calls.length > 1)
          auth.emit("token-refreshed", AUTH_STATE);
        return Effect.succeed(bootstrap);
      }),
    );
    client.pull.mockImplementationOnce(() =>
      Effect.callback<SyncPullPage>((resume) => {
        releasePull = () => resume(Effect.succeed({ collections: [] }));
      }),
    );
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await run(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
    const note = await createNote({ title: "Before logout" });
    typeNote(note.id, "Last edit");
    const word = await createVocabularyWord({ word: "Personal" });
    const organizationWord = await createOrganizationVocabularyWord({
      word: "Organization",
    });

    const flush = run(service.flush());
    await vi.advanceTimersByTimeAsync(1);
    expect(client.bootstrap).toHaveBeenCalledOnce();
    releasePull();
    await flush;

    expect(client.push.mock.calls.flatMap(([mutations]) => mutations)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ syncId: note.id, collection: "note" }),
        expect.objectContaining({ syncId: word.id, scopeId: "user-1" }),
        expect.objectContaining({
          syncId: organizationWord.id,
          scopeId: "org-1",
        }),
      ]),
    );
    expect(testDb.db.select().from(syncOutbox).all()).toEqual([]);
    expect(auth.state).toBe(AUTH_STATE);
    expect(auth.refreshTokenIfNeeded).toHaveBeenCalledWith(true);
  });

  it.each(["offline", "timeout"] as const)(
    "keeps pending changes when final sync fails: %s",
    async (failure) => {
      const run = useFakeEffectTimers();
      const client = new InMemorySyncClient(["vocabulary", "snippet", "note"]);
      service = SettingsSyncService.createForTests(
        auth as unknown as AuthService,
        client,
      );
      await run(service.initialize());
      await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
      const note = await createNote({ title: "Keep my draft" });
      client.push.mockReturnValue(
        failure === "offline"
          ? Effect.fail(
              new CloudNetworkFailure({ message: "Offline", cause: null }),
            )
          : Effect.never,
      );

      const flush = run(Effect.exit(service.flush()));
      await vi.waitFor(() => expect(client.push).toHaveBeenCalledOnce());
      if (failure === "timeout") await vi.advanceTimersByTimeAsync(15_000);
      const exit = await flush;

      expect(() => settleExit(exit)).toThrow(SettingsSyncFlushFailed);
      expect(testDb.db.select().from(syncOutbox).get()?.syncId).toBe(note.id);
      expect(testDb.db.select().from(notes).get()?.id).toBe(note.id);
      expect(auth.state).toBe(AUTH_STATE);
    },
  );

  it("flushes a conflict copy that the download creates", async () => {
    const run = useFakeEffectTimers();
    const client = new InMemorySyncClient(["note"]);
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await run(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
    const note = await createNote({ title: "My draft" });
    client.pull.mockImplementationOnce(() =>
      Effect.sync(() => {
        typeNote(note.id, "Typed during the download");
        return {
          collections: [
            {
              collection: "note",
              items: [
                {
                  collection: "note",
                  syncId: note.id,
                  syncVersion: 2,
                  payload: null,
                },
              ],
              cursor: 2,
              hasMore: false,
            },
          ],
        };
      }),
    );

    await run(service.flush());

    expect(client.push).toHaveBeenCalledTimes(2);
    expect(client.push.mock.calls[1][0]).toMatchObject([
      {
        collection: "note",
        payload: {
          title: "My draft (conflict copy)",
          body: { content: "Typed during the download\n" },
        },
      },
    ]);
    expect(testDb.db.select().from(syncOutbox).all()).toEqual([]);
  });

  it.each(["blocked", "unsupported"] as const)(
    "finishes flushing without retrying %s notes",
    async (reason) => {
      const run = useFakeEffectTimers();
      const client = new InMemorySyncClient(
        reason === "unsupported" ? [] : ["note"],
      );
      service = SettingsSyncService.createForTests(
        auth as unknown as AuthService,
        client,
      );
      await run(service.initialize());
      await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledOnce());
      const note = await createNote({ title: "Keep locally" });
      if (reason === "blocked")
        testDb.db.update(syncOutbox).set({ blockedReason: "too large" }).run();

      await run(service.flush());

      expect(client.bootstrap).toHaveBeenCalledTimes(2);
      expect(client.push).not.toHaveBeenCalled();
      expect(testDb.db.select().from(syncOutbox).get()?.syncId).toBe(note.id);
    },
  );

  it.each(["login", "startup", "resume"] as const)(
    "adopts and uploads signed-out notes on %s",
    async (activation) => {
      const run = useFakeEffectTimers();
      const local = await createNote({
        title: "Signed-out note",
        content: "# Saved before login\n",
      });
      if (activation === "login") auth.state = null;
      if (activation === "resume") {
        await beginUserSyncSession("user-1");
        pauseSyncSession();
      }
      const client = new InMemorySyncClient(["vocabulary", "snippet", "note"]);
      service = SettingsSyncService.createForTests(
        auth as unknown as AuthService,
        client,
      );

      await run(service.initialize());
      if (activation === "login") {
        expect(testDb.db.select().from(notes).get()?.accountId).toBeNull();
        expect(testDb.db.select().from(syncOutbox).all()).toEqual([]);
        auth.state = AUTH_STATE;
        auth.emit("authenticated", AUTH_STATE);
      }
      await vi.waitFor(() => expect(client.push).toHaveBeenCalledOnce());
      expect(testDb.db.select().from(notes).get()).toMatchObject({
        id: local.id,
        accountId: "user-1",
        content: "# Saved before login\n",
      });

      expect(client.push.mock.calls[0][0]).toMatchObject([
        {
          collection: "note",
          scopeId: "user-1",
          syncId: local.id,
          expectedSyncVersion: null,
          payload: {
            title: "Signed-out note",
            body: { content: "# Saved before login\n" },
          },
        },
      ]);
      expect(testDb.db.select().from(syncOutbox).all()).toEqual([]);
    },
  );

  it("syncs notes in bounded batches, filters organization requests, and retains them after authentication expires", async () => {
    await beginUserSyncSession("user-1");
    for (let index = 0; index < 7; index++)
      await createNote({ title: `Note ${index}` });
    const oversized = await createNote({ title: "Local large draft" });
    typeNote(oversized.id, "x".repeat(140000));
    const client = new InMemorySyncClient(["vocabulary", "snippet", "note"]);
    client.bootstrap.mockImplementation(() =>
      Effect.succeed({
        scopes: [
          ...USER_BOOTSTRAP_SCOPES,
          organizationBootstrapScope("org-1", true),
        ],
        collections: ["vocabulary", "snippet", "note"],
        maxPushBatch: 100,
        maxPushBytes: 524288,
        pullLimit: 200,
        itemLimits: {
          note: { maxPayloadBytes: 131072, maxPushBatch: 2, maxPullLimit: 10 },
        },
      }),
    );
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));
    expect(client.push.mock.calls.map(([batch]) => batch.length)).toEqual([
      2, 2, 2, 1,
    ]);
    expect(
      client.pull.mock.calls
        .find(([scope]) => scope === "org")?.[2]
        .map((cursor) => cursor.collection),
    ).toEqual(["vocabulary", "snippet"]);
    expect(testDb.db.select().from(notes).all()).toHaveLength(8);
    expect(testDb.db.select().from(syncOutbox).all()).toMatchObject([
      { syncId: oversized.id, blockedReason: expect.any(String) },
    ]);
    await auth.expireForTest();
    expect(testDb.db.select().from(notes).all()).toHaveLength(8);
    expect(testDb.db.select().from(syncOutbox).all()).toHaveLength(1);
  });

  it("preserves sync metadata when startup is signed out", async () => {
    auth.state = null;
    await testDb.db
      .insert(syncClientState)
      .values({ id: 1, lastOutboxSequence: 4 })
      .onConflictDoUpdate({
        target: syncClientState.id,
        set: { lastOutboxSequence: 4 },
      });
    await testDb.db.insert(syncCollectionState).values({
      scopeType: "user",
      scopeId: "stale-user",
      collection: "vocabulary",
      cursor: 3,
    });

    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      new InMemorySyncClient(),
    );
    await Effect.runPromise(service.initialize());

    expect(await testDb.db.select().from(syncClientState)).toEqual([
      { id: 1, lastOutboxSequence: 4 },
    ]);
    expect(await testDb.db.select().from(syncCollectionState)).toEqual([
      expect.objectContaining({ scopeId: "stale-user", cursor: 3 }),
    ]);
  });

  it("classifies startup authentication dependency failures", async () => {
    const cause = new Error("token store unavailable");
    auth.getAuthState.mockReturnValueOnce(Effect.fail(cause));
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      new InMemorySyncClient(),
    );

    await expect(
      Effect.runPromiseExit(service.initialize()).then(settleExit),
    ).rejects.toEqual(
      new SettingsSyncDependencyFailure({
        message: "Settings sync authentication operation failed",
        dependency: "authentication",
        cause,
      }),
    );
  });

  it("resumes an existing account from its saved cursor on startup", async () => {
    await testDb.db
      .insert(syncClientState)
      .values({ id: 1, lastOutboxSequence: 4 })
      .onConflictDoUpdate({
        target: syncClientState.id,
        set: { lastOutboxSequence: 4 },
      });
    await testDb.db.insert(syncCollectionState).values([
      {
        scopeType: "user",
        scopeId: "user-1",
        collection: "vocabulary",
        cursor: 7,
      },
      {
        scopeType: "user",
        scopeId: "user-1",
        collection: "snippet",
        cursor: 5,
      },
    ]);
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );

    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    expect(client.calls).toEqual(["bootstrap", "pull"]);
    expect(client.pull.mock.calls[0][2]).toEqual([
      { collection: "vocabulary", cursor: 7 },
      { collection: "snippet", cursor: 5 },
    ]);
    expect(await testDb.db.select().from(syncCollectionState)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ collection: "vocabulary", cursor: 7 }),
        expect.objectContaining({ collection: "snippet", cursor: 5 }),
      ]),
    );
  });

  it("binds local edits before startup sync I/O completes", async () => {
    const row = await createVocabularyWord({
      word: "Before refresh",
    });
    await testDb.db
      .insert(syncClientState)
      .values({
        id: 1,
        lastOutboxSequence: 0,
      })
      .onConflictDoUpdate({
        target: syncClientState.id,
        set: { lastOutboxSequence: 0 },
      });
    await testDb.db.insert(syncCollectionState).values([
      {
        scopeType: "user",
        scopeId: "user-1",
        collection: "vocabulary",
        cursor: 1,
      },
      {
        scopeType: "user",
        scopeId: "user-1",
        collection: "snippet",
        cursor: 0,
      },
    ]);
    await testDb.db.insert(syncItemState).values({
      scopeType: "user",
      scopeId: "user-1",
      collection: "vocabulary",
      syncId: row.id,
      acceptedSyncVersion: 1,
      acceptedPayload: { word: "Before refresh", replacement: null },
    });

    const client = new InMemorySyncClient();
    let releaseBootstrap!: (value: SyncBootstrap) => void;
    client.bootstrap.mockImplementationOnce(() =>
      Effect.callback<SyncBootstrap>((resume) => {
        releaseBootstrap = (value) => resume(Effect.succeed(value));
      }),
    );
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );

    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledOnce());
    await updateVocabulary(row.id, { word: "Edited during refresh" });
    expect((await testDb.db.select().from(syncOutbox))[0]).toMatchObject({
      syncId: row.id,
      desiredBaseSyncVersion: 1,
      desiredPayload: {
        word: "Edited during refresh",
        replacement: null,
      },
    });

    releaseBootstrap({
      scopes: USER_BOOTSTRAP_SCOPES,
      collections: ["vocabulary", "snippet"],
      maxPushBatch: 100,
      maxPushBytes: 524288,
      pullLimit: 200,
    });
    await vi.waitFor(() => expect(client.push).toHaveBeenCalledOnce());

    expect(client.push.mock.calls[0][0][0]).toMatchObject({
      syncId: row.id,
      expectedSyncVersion: 1,
      payload: { word: "Edited during refresh", replacement: null },
    });
  });

  it("preserves durable sync progress across clean shutdown", async () => {
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    await Effect.runPromise(service.shutdown());
    service = null;

    expect(await testDb.db.select().from(syncClientState)).toHaveLength(1);
    expect(await testDb.db.select().from(syncCollectionState)).toHaveLength(5);
  });

  it("can initialize the same service again after clean shutdown", async () => {
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    await Effect.runPromise(service.shutdown());
    const firstInitialize = Effect.runPromise(service.initialize());
    const secondInitialize = Effect.runPromise(service.initialize());
    await Promise.all([firstInitialize, secondInitialize]);

    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));
  });

  it("starts a fresh lifecycle when initialization is requested after shutdown", async () => {
    let releaseInitialAuth!: (state: AuthState | null) => void;
    auth.getAuthState
      .mockImplementationOnce(() =>
        Effect.callback<AuthState | null>((resume) => {
          releaseInitialAuth = (state) => resume(Effect.succeed(state));
        }),
      )
      .mockReturnValue(Effect.succeed(AUTH_STATE));
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );

    const initialInitialize = Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(auth.getAuthState).toHaveBeenCalledOnce());
    await Effect.runPromise(service.shutdown());

    const restartedInitialize = Effect.runPromise(service.initialize());
    releaseInitialAuth(AUTH_STATE);
    await Promise.all([initialInitialize, restartedInitialize]);

    expect(auth.getAuthState).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
  });

  it("stops a restart requested immediately after clean shutdown", async () => {
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
    await Effect.runPromise(service.shutdown());

    const restartedInitialize = Effect.runPromise(service.initialize());
    const restartedShutdown = Effect.runPromise(service.shutdown());
    await Promise.all([restartedInitialize, restartedShutdown]);
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(client.pull).toHaveBeenCalledOnce();
    expect(auth.listenerCount("authenticated")).toBe(0);
    expect(auth.beforeLogout).toBeNull();
  });

  it("cancels a restart queued while shutdown is still running", async () => {
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    const initialShutdown = Effect.runPromise(service.shutdown());
    const queuedRestart = Effect.runPromise(service.initialize());
    const finalShutdown = Effect.runPromise(service.shutdown());
    await Promise.all([initialShutdown, queuedRestart, finalShutdown]);
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(client.pull).toHaveBeenCalledOnce();
    expect(auth.listenerCount("authenticated")).toBe(0);
    expect(auth.beforeLogout).toBeNull();
  });

  it("keeps shared shutdown cleanup alive when its first caller is interrupted", async () => {
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    const internal = service as unknown as {
      supervisor: {
        handleShutdownEvent: (...args: unknown[]) => Effect.Effect<void, never>;
      };
    };
    const originalHandleShutdown = internal.supervisor.handleShutdownEvent.bind(
      internal.supervisor,
    );
    let shutdownStarted = false;
    let releaseShutdown!: () => void;
    vi.spyOn(internal.supervisor, "handleShutdownEvent").mockImplementationOnce(
      (...args) =>
        Effect.callback<void>((resume) => {
          shutdownStarted = true;
          releaseShutdown = () => resume(originalHandleShutdown(...args));
        }),
    );

    const firstCaller = Effect.runFork(service.shutdown());
    await vi.waitFor(() => expect(shutdownStarted).toBe(true));
    const sharedCaller = Effect.runPromise(service.shutdown());
    const interruptFirstCaller = Effect.runPromise(
      Fiber.interrupt(firstCaller),
    );

    releaseShutdown();
    await sharedCaller;
    await interruptFirstCaller;

    expect(auth.listenerCount("authenticated")).toBe(0);
    expect(auth.beforeLogout).toBeNull();
  });

  it("starts one lifecycle when restart is requested during shutdown", async () => {
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    const stopping = Effect.runPromise(service.shutdown());
    const firstRestart = Effect.runPromise(service.initialize());
    const secondRestart = Effect.runPromise(service.initialize());
    await Promise.all([stopping, firstRestart, secondRestart]);

    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));
    expect(auth.listenerCount("authenticated")).toBe(1);
    expect(auth.beforeLogout).not.toBeNull();
  });

  it("keeps every restart caller pending until shared initialization completes", async () => {
    let releaseRestartAuth!: (state: AuthState | null) => void;
    auth.getAuthState
      .mockReturnValueOnce(Effect.succeed(AUTH_STATE))
      .mockImplementationOnce(() =>
        Effect.callback<AuthState | null>((resume) => {
          releaseRestartAuth = (state) => resume(Effect.succeed(state));
        }),
      );
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    const stopping = Effect.runPromise(service.shutdown());
    const firstRestart = stopping.then(() =>
      Effect.runPromise(service!.initialize()),
    );
    const queuedRestart = Effect.runPromise(service.initialize());
    let queuedRestartSettled = false;
    void queuedRestart.then(() => {
      queuedRestartSettled = true;
    });

    await stopping;
    await vi.waitFor(() => expect(auth.getAuthState).toHaveBeenCalledTimes(2));
    expect(queuedRestartSettled).toBe(false);

    releaseRestartAuth(AUTH_STATE);
    await Promise.all([firstRestart, queuedRestart]);
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));
  });

  it("resumes a pending outbox after restart without logout", async () => {
    await beginUserSyncSession("user-1");
    await createVocabularyWord({
      word: "Pending",
    });
    const local = await createNote({ title: "Written while offline" });
    typeNote(local.id, "Pending offline note");
    const unavailableClient = {
      bootstrap: vi.fn(() =>
        Effect.fail(
          new CloudNetworkFailure({
            message: "offline",
            cause: new Error("offline"),
          }),
        ),
      ),
      pull: vi.fn(),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      unavailableClient,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() =>
      expect(unavailableClient.bootstrap).toHaveBeenCalledOnce(),
    );
    expect(await testDb.db.select().from(syncOutbox)).toHaveLength(2);
    expect(testDb.db.select().from(notes).get()).toMatchObject({
      id: local.id,
      accountId: "user-1",
      content: "Pending offline note\n",
    });

    await Effect.runPromise(service.shutdown());
    service = null;

    const resumedClient = new InMemorySyncClient([
      "vocabulary",
      "snippet",
      "note",
    ]);
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      resumedClient,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => {
      expect(resumedClient.push).toHaveBeenCalledOnce();
      expect(resumedClient.pull).toHaveBeenCalledOnce();
    });

    expect(resumedClient.push.mock.calls[0][0]).toMatchObject([
      {
        expectedSyncVersion: null,
        payload: { word: "Pending", replacement: null },
      },
      {
        collection: "note",
        syncId: local.id,
        expectedSyncVersion: null,
        payload: {
          title: "Written while offline",
          body: { content: "Pending offline note\n" },
        },
      },
    ]);
    expect(await testDb.db.select().from(syncOutbox)).toEqual([]);
    expect(resumedClient.pull.mock.calls[0][2]).toEqual([
      { collection: "vocabulary", cursor: 0 },
      { collection: "snippet", cursor: 0 },
      { collection: "note", cursor: 0 },
    ]);
  });

  it("downloads before it uploads rows from before the sign-in", async () => {
    await createVocabularyWord({ word: "teh", replacementWord: "old" });
    await createVocabularyWord({ word: "Only here" });
    const client = new InMemorySyncClient();
    client.addItem({
      collection: "vocabulary",
      syncId: "11111111-1111-4111-8111-111111111111",
      payload: { word: "teh", replacement: "the" },
    });
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );

    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.push).toHaveBeenCalledOnce());

    expect(client.calls).toEqual(["bootstrap", "pull", "push"]);
    expect(client.push.mock.calls[0][0]).toMatchObject([
      { payload: { word: "Only here" } },
    ]);
    await vi.waitFor(() =>
      expect(testDb.db.select().from(syncOutbox).all()).toEqual([]),
    );
    expect(
      testDb.db.select().from(vocabulary).orderBy(vocabulary.word).all(),
    ).toMatchObject([
      { word: "Only here" },
      { word: "teh", replacementWord: "the" },
    ]);
  });

  it("keeps rows from before the sign-in out of the queue until a download succeeds", async () => {
    await createVocabularyWord({ word: "Old" });
    const client = new InMemorySyncClient();
    client.pull.mockImplementationOnce(() =>
      Effect.fail(new CloudNetworkFailure({ message: "Offline", cause: null })),
    );
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
    expect(testDb.db.select().from(syncOutbox).all()).toEqual([]);

    await vi.waitFor(() => {
      service!.wake();
      expect(client.push).toHaveBeenCalledOnce();
    });
    expect(client.calls.slice(-2)).toEqual(["pull", "push"]);
  });

  it("syncs only collections advertised by bootstrap", async () => {
    await createVocabularyWord({
      word: "Amical",
    });
    await createSnippet({ trigger: "sig", content: "Regards" });
    const client = new InMemorySyncClient(["vocabulary"]);
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );

    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => {
      expect(client.push).toHaveBeenCalledOnce();
      expect(client.pull).toHaveBeenCalledOnce();
    });

    expect(client.push.mock.calls[0][0]).toEqual([
      expect.objectContaining({ collection: "vocabulary" }),
    ]);
    expect(client.pull.mock.calls[0][2]).toEqual([
      { collection: "vocabulary", cursor: 0 },
    ]);
    expect(await testDb.db.select().from(syncOutbox)).toEqual([]);
    expect(hasUnsyncedRows("user-1", ["snippet"])).toBe(true);
  });

  it("resumes existing cursors when signing back in", async () => {
    auth.state = null;
    await testDb.db.insert(syncCollectionState).values([
      {
        scopeType: "user",
        scopeId: "user-1",
        collection: "vocabulary",
        cursor: 7,
      },
      {
        scopeType: "user",
        scopeId: "user-1",
        collection: "snippet",
        cursor: 5,
      },
    ]);
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());

    auth.state = AUTH_STATE;
    auth.emit("authenticated", AUTH_STATE);
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    expect(client.pull.mock.calls[0][2]).toEqual([
      { collection: "vocabulary", cursor: 7 },
      { collection: "snippet", cursor: 5 },
    ]);
  });

  it("ignores token refresh until explicit login binding is active", async () => {
    auth.state = null;
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());

    auth.state = AUTH_STATE;
    auth.emit("authenticated", AUTH_STATE);
    auth.emit("token-refreshed", AUTH_STATE);

    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
    expect(client.bootstrap).toHaveBeenCalledOnce();
  });

  it("ignores a same-turn wake while token refresh is rebinding sync", async () => {
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    auth.emit("token-refreshed", AUTH_STATE);
    service.wake();

    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(client.bootstrap).toHaveBeenCalledTimes(2);
    expect(client.pull).toHaveBeenCalledTimes(2);
  });

  it("retains organization state and retries after AuthenticationRequired", async () => {
    let rejectBootstrap = false;
    const client = {
      bootstrap: vi.fn(() =>
        rejectBootstrap
          ? Effect.fail(
              new AuthenticationRequired({
                message: "Request rejected",
              }),
            )
          : Effect.succeed({
              scopes: [
                ...USER_BOOTSTRAP_SCOPES,
                organizationBootstrapScope("org-1", true),
              ],
              collections: ["vocabulary", "snippet"],
              maxPushBatch: 100,
              maxPushBytes: 524288,
              pullLimit: 200,
            } satisfies SyncBootstrap),
      ),
      pull: vi.fn(
        (
          _scopeType: "user" | "org",
          _scopeId: string,
          cursors: ReadonlyArray<{
            collection: "vocabulary" | "snippet" | "note";
            cursor: number;
          }>,
        ) =>
          Effect.succeed({
            collections: cursors.map(({ collection, cursor }) => ({
              collection,
              items: [],
              cursor,
              hasMore: false,
            })),
          } satisfies SyncPullPage),
      ),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));

    const row = await createOrganizationVocabularyWord({ word: "Keep" });
    rejectBootstrap = true;
    auth.emit("token-refreshed", AUTH_STATE);
    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledTimes(3));
    await vi.waitFor(() =>
      expect(auth.refreshTokenIfNeeded).toHaveBeenCalledWith(true),
    );

    expect(await testDb.db.select().from(vocabulary)).toEqual([
      expect.objectContaining({ id: row.id, scopeId: "org-1" }),
    ]);
    expect(await testDb.db.select().from(syncOutbox)).toEqual([
      expect.objectContaining({
        scopeType: "org",
        scopeId: "org-1",
        syncId: row.id,
      }),
    ]);
    service.wake();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.bootstrap).toHaveBeenCalledTimes(3);
  });

  it("retries once after AuthenticationRequired without forcing a second refresh", async () => {
    await beginUserSyncSession("user-1");
    await createVocabularyWord({ word: "Pending" });
    auth.refreshTokenIfNeeded.mockImplementationOnce(() =>
      Effect.sync(() => {
        auth.emit("token-refreshed", AUTH_STATE);
      }),
    );
    const client = {
      bootstrap: vi.fn(() =>
        Effect.fail(
          new AuthenticationRequired({
            message: "Token rejected",
          }),
        ),
      ),
      pull: vi.fn(),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );

    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(auth.refreshTokenIfNeeded).toHaveBeenCalledTimes(1);
    expect(auth.refreshTokenIfNeeded).toHaveBeenCalledWith(true);
    expect(client.bootstrap).toHaveBeenCalledTimes(2);
    expect(client.pull).not.toHaveBeenCalled();
    expect(client.push).not.toHaveBeenCalled();
    expect(await testDb.db.select().from(syncOutbox)).toHaveLength(1);
  });

  it("retries once and retains blocked work when forced refresh emits no event", async () => {
    await beginUserSyncSession("user-1");
    await createVocabularyWord({ word: "Pending" });
    const client = {
      bootstrap: vi.fn(() =>
        Effect.fail(
          new AuthenticationRequired({
            message: "Token rejected",
          }),
        ),
      ),
      pull: vi.fn(),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );

    await Effect.runPromise(service.initialize());
    await vi.waitFor(() =>
      expect(auth.refreshTokenIfNeeded).toHaveBeenCalledWith(true),
    );
    service.wake();
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(auth.refreshTokenIfNeeded).toHaveBeenCalledTimes(1);
    expect(client.bootstrap).toHaveBeenCalledTimes(2);
    expect(await testDb.db.select().from(syncOutbox)).toHaveLength(1);
  });

  it("purges persisted organization state after bootstrap HTTP 403", async () => {
    const personal = await createVocabularyWord({ word: "Personal" });
    await beginUserSyncSession("user-1");
    await reconcileSyncScopes("user-1", [
      ...USER_BOOTSTRAP_SCOPES,
      organizationBootstrapScope("org-1", true),
    ]);
    const organization = await createOrganizationVocabularyWord({
      word: "Organization",
    });
    pauseSyncSession();

    const client = {
      bootstrap: vi.fn(() =>
        Effect.fail(
          new AccessForbidden({
            message: "Forbidden",
            meta: { httpStatus: 403 },
          }),
        ),
      ),
      pull: vi.fn(),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledOnce());
    await vi.waitFor(async () => {
      expect(
        (await testDb.db.select().from(vocabulary)).filter(
          (row) => row.scopeType === "org",
        ),
      ).toEqual([]);
    });

    expect(await testDb.db.select().from(vocabulary)).toEqual([
      expect.objectContaining({ id: personal.id, scopeType: "user" }),
    ]);
    expect(await testDb.db.select().from(syncOutbox)).not.toContainEqual(
      expect.objectContaining({ syncId: organization.id }),
    );
    expect(
      (await testDb.db.select().from(syncCollectionState)).filter(
        (row) => row.scopeType === "org",
      ),
    ).toEqual([]);
    expect(
      (await testDb.db.select().from(syncScopeState)).filter(
        (row) => row.scopeType === "org",
      ),
    ).toEqual([]);
    expect(auth.refreshTokenIfNeeded).not.toHaveBeenCalled();
  });

  it("ignores an in-flight HTTP 401 that completes after token refresh", async () => {
    const firstBootstrap: {
      reject?: (error: AuthenticationRequired) => void;
      interrupted?: boolean;
    } = {};
    const client = {
      bootstrap: vi.fn(() => {
        if (client.bootstrap.mock.calls.length === 1) {
          return Effect.callback<SyncBootstrap, AuthenticationRequired>(
            (resume) => {
              firstBootstrap.reject = (error) => resume(Effect.fail(error));
              return Effect.sync(() => {
                firstBootstrap.interrupted = true;
              });
            },
          );
        }
        return Effect.succeed({
          scopes: USER_BOOTSTRAP_SCOPES,
          collections: ["vocabulary", "snippet"] as Array<
            "vocabulary" | "snippet"
          >,
          maxPushBatch: 100,
          maxPushBytes: 524288,
          pullLimit: 200,
        });
      }),
      pull: vi.fn(
        (
          _scopeType: "user" | "org",
          _scopeId: string,
          cursors: ReadonlyArray<{
            collection: "vocabulary" | "snippet" | "note";
            cursor: number;
          }>,
        ) =>
          Effect.succeed({
            collections: cursors.map(({ collection, cursor }) => ({
              collection,
              items: [],
              cursor,
              hasMore: false,
            })),
          } satisfies SyncPullPage),
      ),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledOnce());

    auth.emit("token-refreshed", AUTH_STATE);
    await vi.waitFor(() => expect(firstBootstrap.interrupted).toBe(true));
    firstBootstrap.reject?.(
      new AuthenticationRequired({
        message: "Stale token",
        meta: { httpStatus: 401 },
      }),
    );

    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
    expect(auth.refreshTokenIfNeeded).not.toHaveBeenCalled();
  });

  it.each([
    { status: 401, retained: true, cleanupDefect: false },
    { status: 403, retained: false, cleanupDefect: false },
    { status: 401, retained: true, cleanupDefect: true },
    { status: 403, retained: true, cleanupDefect: true },
  ])(
    "handles organization pull HTTP $status (cleanup defect: $cleanupDefect)",
    async ({ status, retained, cleanupDefect }) => {
      let rejectOrganizationPull = false;
      const defect = new Error("pull cleanup failed");
      const logError = vi.spyOn(logger.main, "error");
      const syncId = "11111111-1111-4111-8111-111111111111";
      const client = {
        bootstrap: vi.fn(
          (): Effect.Effect<SyncBootstrap> =>
            Effect.succeed({
              scopes: [
                ...USER_BOOTSTRAP_SCOPES,
                organizationBootstrapScope("org-1", true),
              ],
              collections: ["vocabulary", "snippet"],
              maxPushBatch: 100,
              maxPushBytes: 524288,
              pullLimit: 200,
            }),
        ),
        pull: vi.fn(
          (
            scopeType: "user" | "org",
            _scopeId: string,
            cursors: ReadonlyArray<{
              collection: "vocabulary" | "snippet" | "note";
              cursor: number;
            }>,
          ) =>
            scopeType === "org" && rejectOrganizationPull
              ? Effect.fail(
                  status === 401
                    ? new AuthenticationRequired({
                        message: "Scope rejected",
                        meta: { httpStatus: 401 },
                      })
                    : new AccessForbidden({
                        message: "Scope rejected",
                        meta: { httpStatus: 403 },
                      }),
                ).pipe(
                  Effect.ensuring(
                    cleanupDefect ? Effect.die(defect) : Effect.void,
                  ),
                )
              : Effect.succeed({
                  collections: cursors.map(({ collection, cursor }) => ({
                    collection,
                    items:
                      scopeType === "org" &&
                      collection === "vocabulary" &&
                      cursor === 0
                        ? [
                            {
                              collection,
                              syncId,
                              syncVersion: 1,
                              payload: {
                                word: "Organization",
                                replacement: null,
                              },
                            },
                          ]
                        : [],
                    cursor:
                      scopeType === "org" &&
                      collection === "vocabulary" &&
                      cursor === 0
                        ? 1
                        : cursor,
                    hasMore: false,
                  })),
                }),
        ),
        push: vi.fn(),
      };
      service = SettingsSyncService.createForTests(
        auth as unknown as AuthService,
        client,
      );
      await Effect.runPromise(service.initialize());
      await vi.waitFor(() => {
        expect(testDb.db.select().from(vocabulary).all()).toEqual([
          expect.objectContaining({ id: syncId, scopeId: "org-1" }),
        ]);
      });

      rejectOrganizationPull = true;
      service.wake();
      await vi.waitFor(() =>
        expect(client.pull).toHaveBeenCalledTimes(
          status === 401 && !cleanupDefect ? 6 : 4,
        ),
      );
      await vi.waitFor(() => {
        expect(
          testDb.db
            .select()
            .from(vocabulary)
            .all()
            .some((row) => row.id === syncId),
        ).toBe(retained);
      });

      if (cleanupDefect) {
        expect(logError).toHaveBeenCalledWith(
          "Settings sync attempt failed unexpectedly",
          expect.objectContaining({
            defects: [
              expect.objectContaining({ message: "Scope rejected" }),
              defect,
            ],
          }),
        );
      }
      if (status === 401 && !cleanupDefect) {
        expect(auth.refreshTokenIfNeeded).toHaveBeenCalledWith(true);
      } else {
        expect(auth.refreshTokenIfNeeded).not.toHaveBeenCalled();
      }
    },
  );

  it("revalidates bootstrap before syncing later edits", async () => {
    auth.state = null;
    const row = await createVocabularyWord({
      word: "Amical",
    });
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());

    auth.state = AUTH_STATE;
    auth.emit("authenticated", AUTH_STATE);

    await vi.waitFor(async () => {
      expect(client.push).toHaveBeenCalledTimes(1);
      expect(await testDb.db.select().from(syncOutbox)).toEqual([]);
    });
    expect(client.calls).toEqual(["bootstrap", "pull", "push"]);
    expect(client.push.mock.calls[0][0][0]).toMatchObject({
      collection: "vocabulary",
      scopeType: "user",
      scopeId: "user-1",
      expectedSyncVersion: null,
      payload: { word: "Amical", replacement: null },
    });

    await updateVocabulary(row.id, { word: "Amical Desktop" });

    await vi.waitFor(
      () => {
        expect(client.push).toHaveBeenCalledTimes(2);
      },
      { timeout: 2_000 },
    );
    expect(client.bootstrap).toHaveBeenCalledTimes(2);
    expect(client.push.mock.calls[1][0][0]).toMatchObject({
      expectedSyncVersion: 1,
      payload: { word: "Amical Desktop", replacement: null },
    });
  });

  it("preserves durable outbox order across collections", async () => {
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    await createSnippet({ trigger: "first", content: "First" });
    await createVocabularyWord({
      word: "Second",
    });

    await vi.waitFor(() => expect(client.push).toHaveBeenCalledOnce(), {
      timeout: 2_000,
    });
    expect(client.push.mock.calls[0][0]).toEqual([
      expect.objectContaining({
        collection: "snippet",
        payload: { trigger: "first", content: "First" },
      }),
      expect.objectContaining({
        collection: "vocabulary",
        payload: { word: "Second", replacement: null },
      }),
    ]);
  });

  it("drains every bounded push batch before pulling", async () => {
    await beginUserSyncSession("user-1");
    await bulkImportVocabulary(
      Array.from({ length: 101 }, (_, index) => ({
        word: `Word ${index}`,
      })),
    );
    const client = new InMemorySyncClient(["vocabulary", "snippet"], 1);
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );

    await Effect.runPromise(service.initialize());
    await vi.waitFor(
      () => {
        expect(client.push).toHaveBeenCalledTimes(101);
        expect(client.pull).toHaveBeenCalledOnce();
      },
      { timeout: 10_000 },
    );

    expect(client.calls.indexOf("pull")).toBe(102);
    expect(client.calls.at(-1)).toBe("pull");
  });

  it("does not cut a swap of two names between two pushes", async () => {
    const client = new InMemorySyncClient(["snippet"], 3);
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    const create = (trigger: string) =>
      createSnippet({ trigger, content: trigger });
    const [old, left, right] = [
      await create("addr"),
      await create("left"),
      await create("right"),
    ];
    await Effect.runPromise(service.flush());
    client.push.mockClear();

    await deleteSnippet(old.id);
    const replacement = await create("addr");
    await updateSnippet(left.id, { trigger: "temporary" });
    await updateSnippet(right.id, { trigger: "left" });
    await updateSnippet(left.id, { trigger: "right" });
    await Effect.runPromise(service.flush());

    expect(
      client.push.mock.calls.map(([batch]) => batch.map((item) => item.syncId)),
    ).toEqual([
      [old.id, replacement.id],
      [right.id, left.id],
    ]);
  });

  it("activates organization sync and applies advertised write capability", async () => {
    let canWrite = false;
    let version = 0;
    const client = {
      bootstrap: vi.fn(
        (): Effect.Effect<SyncBootstrap> =>
          Effect.succeed({
            scopes: [
              ...USER_BOOTSTRAP_SCOPES,
              organizationBootstrapScope("org-1", canWrite),
            ],
            collections: ["vocabulary", "snippet"],
            maxPushBatch: 100,
            maxPushBytes: 524288,
            pullLimit: 200,
          }),
      ),
      pull: vi.fn(
        (
          _scopeType: "user" | "org",
          _scopeId: string,
          cursors: ReadonlyArray<{
            collection: "vocabulary" | "snippet" | "note";
            cursor: number;
          }>,
        ) =>
          Effect.succeed({
            collections: cursors.map(({ collection, cursor }) => ({
              collection,
              items: [],
              cursor,
              hasMore: false,
            })),
          } satisfies SyncPullPage),
      ),
      push: vi.fn((mutations: SyncPushMutation[]) =>
        Effect.sync(() =>
          mutations.map((mutation) => ({
            status: "ok" as const,
            syncId: mutation.syncId,
            syncVersion: ++version,
            applied: true,
          })),
        ),
      ),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());

    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));
    expect(client.pull.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ["user", "user-1"],
      ["org", "org-1"],
    ]);
    await expect(
      createOrganizationVocabularyWord({ word: "Blocked" }),
    ).rejects.toThrow("read-only");
    expect(client.push).not.toHaveBeenCalled();

    canWrite = true;
    auth.emit("token-refreshed", AUTH_STATE);
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(4));
    const row = await createOrganizationVocabularyWord({ word: "Published" });
    await vi.waitFor(() => expect(client.push).toHaveBeenCalledOnce(), {
      timeout: 2_000,
    });
    expect(client.push.mock.calls[0][0]).toEqual([
      expect.objectContaining({
        scopeType: "org",
        scopeId: "org-1",
        syncId: row.id,
      }),
    ]);
  });

  it("revalidates a rejected organization push and keeps advertised read access", async () => {
    let canWrite = true;
    const client = {
      bootstrap: vi.fn(
        (): Effect.Effect<SyncBootstrap> =>
          Effect.succeed({
            scopes: [
              ...USER_BOOTSTRAP_SCOPES,
              organizationBootstrapScope("org-1", canWrite),
            ],
            collections: ["vocabulary", "snippet"],
            maxPushBatch: 100,
            maxPushBytes: 524288,
            pullLimit: 200,
          }),
      ),
      pull: vi.fn(
        (
          _scopeType: "user" | "org",
          _scopeId: string,
          cursors: ReadonlyArray<{
            collection: "vocabulary" | "snippet" | "note";
            cursor: number;
          }>,
        ) =>
          Effect.succeed({
            collections: cursors.map(({ collection, cursor }) => ({
              collection,
              items: [],
              cursor,
              hasMore: false,
            })),
          } satisfies SyncPullPage),
      ),
      push: vi.fn((mutations: SyncPushMutation[]) =>
        Effect.sync(() => {
          canWrite = false;
          return mutations.map((mutation) => ({
            status: "error" as const,
            syncId: mutation.syncId,
            reason: "unauthorized_scope" as const,
            message: "Role can no longer write",
          }));
        }),
      ),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));

    const row = await createOrganizationVocabularyWord({ word: "Rejected" });
    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledTimes(3), {
      timeout: 2_000,
    });
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(5));

    expect(await testDb.db.select().from(syncOutbox)).toEqual([]);
    expect(await testDb.db.select().from(vocabulary)).not.toContainEqual(
      expect.objectContaining({ id: row.id }),
    );
    expect(await testDb.db.select().from(syncScopeState)).toContainEqual(
      expect.objectContaining({
        scopeType: "org",
        scopeId: "org-1",
        canWrite: false,
      }),
    );
    await expect(
      createOrganizationVocabularyWord({ word: "Still blocked" }),
    ).rejects.toThrow("read-only");
  });

  it("revalidates a rejected organization push and purges lost access", async () => {
    let organizationAvailable = true;
    const client = {
      bootstrap: vi.fn(
        (): Effect.Effect<SyncBootstrap> =>
          Effect.succeed({
            scopes: [
              ...USER_BOOTSTRAP_SCOPES,
              ...(organizationAvailable
                ? [organizationBootstrapScope("org-1", true)]
                : []),
            ],
            collections: ["vocabulary", "snippet"],
            maxPushBatch: 100,
            maxPushBytes: 524288,
            pullLimit: 200,
          }),
      ),
      pull: vi.fn(
        (
          _scopeType: "user" | "org",
          _scopeId: string,
          cursors: ReadonlyArray<{
            collection: "vocabulary" | "snippet" | "note";
            cursor: number;
          }>,
        ) =>
          Effect.succeed({
            collections: cursors.map(({ collection, cursor }) => ({
              collection,
              items: [],
              cursor,
              hasMore: false,
            })),
          } satisfies SyncPullPage),
      ),
      push: vi.fn((mutations: SyncPushMutation[]) =>
        Effect.sync(() => {
          organizationAvailable = false;
          return mutations.map((mutation) => ({
            status: "error" as const,
            syncId: mutation.syncId,
            reason: "unauthorized_scope" as const,
            message: "Organization access was removed",
          }));
        }),
      ),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));

    await createOrganizationVocabularyWord({ word: "Remove" });
    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledTimes(3), {
      timeout: 2_000,
    });
    await vi.waitFor(() => {
      expect(
        testDb.db
          .select()
          .from(syncScopeState)
          .all()
          .filter((row) => row.scopeType === "org"),
      ).toEqual([]);
    });

    expect(
      (await testDb.db.select().from(vocabulary)).filter(
        (row) => row.scopeType === "org",
      ),
    ).toEqual([]);
    expect(
      (await testDb.db.select().from(syncOutbox)).filter(
        (row) => row.scopeType === "org",
      ),
    ).toEqual([]);
  });

  it("purges the previous organization on switch and access loss", async () => {
    let organizationId: string | null = "org-1";
    const remoteIds = {
      "org-1": "11111111-1111-4111-8111-111111111111",
      "org-2": "22222222-2222-4222-8222-222222222222",
    } as const;
    const client = {
      bootstrap: vi.fn(
        (): Effect.Effect<SyncBootstrap> =>
          Effect.succeed({
            scopes: [
              ...USER_BOOTSTRAP_SCOPES,
              ...(organizationId
                ? [organizationBootstrapScope(organizationId, true)]
                : []),
            ],
            collections: ["vocabulary", "snippet"],
            maxPushBatch: 100,
            maxPushBytes: 524288,
            pullLimit: 200,
          }),
      ),
      pull: vi.fn(
        (
          scopeType: "user" | "org",
          scopeId: string,
          cursors: ReadonlyArray<{
            collection: "vocabulary" | "snippet" | "note";
            cursor: number;
          }>,
        ) =>
          Effect.succeed({
            collections: cursors.map(({ collection, cursor }) => {
              if (
                scopeType === "org" &&
                collection === "vocabulary" &&
                cursor === 0
              ) {
                const id = remoteIds[scopeId as keyof typeof remoteIds];
                return {
                  collection,
                  items: [
                    {
                      collection,
                      syncId: id,
                      syncVersion: 1,
                      payload: { word: scopeId, replacement: null },
                    },
                  ],
                  cursor: 1,
                  hasMore: false,
                };
              }
              return { collection, items: [], cursor, hasMore: false };
            }),
          } satisfies SyncPullPage),
      ),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => {
      expect(testDb.db.select().from(vocabulary).all()).toEqual([
        expect.objectContaining({ scopeId: "org-1", word: "org-1" }),
      ]);
    });

    await createOrganizationVocabularyWord({ word: "Queued for org 1" });
    organizationId = "org-2";
    auth.emit("token-refreshed", AUTH_STATE);
    await vi.waitFor(() => {
      expect(testDb.db.select().from(vocabulary).all()).toEqual([
        expect.objectContaining({ scopeId: "org-2", word: "org-2" }),
      ]);
    });
    expect(await testDb.db.select().from(syncOutbox)).toEqual([]);

    organizationId = null;
    auth.emit("token-refreshed", AUTH_STATE);
    await vi.waitFor(() => {
      expect(testDb.db.select().from(vocabulary).all()).toEqual([]);
      expect(
        testDb.db
          .select()
          .from(syncCollectionState)
          .all()
          .filter((row) => row.scopeType === "org"),
      ).toEqual([]);
    });
  });

  it("fences an in-flight organization pull before switching organizations", async () => {
    let organizationId = "org-1";
    const oldPull: {
      resolve?: (page: SyncPullPage) => void;
      interrupted?: boolean;
    } = {};
    const client = {
      bootstrap: vi.fn(
        (): Effect.Effect<SyncBootstrap> =>
          Effect.succeed({
            scopes: [
              ...USER_BOOTSTRAP_SCOPES,
              organizationBootstrapScope(organizationId, true),
            ],
            collections: ["vocabulary", "snippet"],
            maxPushBatch: 100,
            maxPushBytes: 524288,
            pullLimit: 200,
          }),
      ),
      pull: vi.fn(
        (
          scopeType: "user" | "org",
          scopeId: string,
          cursors: ReadonlyArray<{
            collection: "vocabulary" | "snippet" | "note";
            cursor: number;
          }>,
        ) => {
          if (scopeType === "org" && scopeId === "org-1") {
            return Effect.callback<SyncPullPage>((resume) => {
              oldPull.resolve = (page) => resume(Effect.succeed(page));
              return Effect.sync(() => {
                oldPull.interrupted = true;
              });
            });
          }
          return Effect.succeed({
            collections: cursors.map(({ collection, cursor }) => ({
              collection,
              items: [],
              cursor,
              hasMore: false,
            })),
          });
        },
      ),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(oldPull.resolve).toBeDefined());

    organizationId = "org-2";
    auth.emit("token-refreshed", AUTH_STATE);
    await vi.waitFor(() => expect(oldPull.interrupted).toBe(true));
    oldPull.resolve?.({
      collections: [
        {
          collection: "vocabulary",
          items: [
            {
              collection: "vocabulary",
              syncId: "11111111-1111-4111-8111-111111111111",
              syncVersion: 1,
              payload: { word: "Old organization", replacement: null },
            },
          ],
          cursor: 1,
          hasMore: false,
        },
        {
          collection: "snippet",
          items: [],
          cursor: 0,
          hasMore: false,
        },
      ],
    });

    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => {
      expect(
        testDb.db
          .select()
          .from(syncScopeState)
          .all()
          .filter((row) => row.scopeType === "org"),
      ).toEqual([expect.objectContaining({ scopeId: "org-2" })]);
    });
    expect(await testDb.db.select().from(vocabulary)).toEqual([]);
  });

  it("preserves sync state and ignores a pull response after authentication expires", async () => {
    const pullState: {
      resolve?: (page: SyncPullPage) => void;
      interrupted?: boolean;
    } = {};
    const client = {
      bootstrap: vi.fn(() =>
        Effect.succeed({
          scopes: USER_BOOTSTRAP_SCOPES,
          collections: ["vocabulary", "snippet"] as Array<
            "vocabulary" | "snippet"
          >,
          maxPushBatch: 100,
          maxPushBytes: 524288,
          pullLimit: 200,
        }),
      ),
      pull: vi.fn(() =>
        Effect.callback<SyncPullPage>((resume) => {
          pullState.resolve = (page) => resume(Effect.succeed(page));
          return Effect.sync(() => {
            pullState.interrupted = true;
          });
        }),
      ),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());

    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
    await testDb.db.insert(vocabulary).values([
      { word: "Personal", scopeType: "user", scopeId: "" },
      {
        word: "Organization",
        scopeType: "org",
        scopeId: "org-1",
      },
    ]);
    await auth.expireForTest();
    expect(pullState.interrupted).toBe(true);
    expect(await testDb.db.select().from(syncClientState)).toHaveLength(1);
    expect(await testDb.db.select().from(syncCollectionState)).toHaveLength(5);
    expect(await testDb.db.select().from(syncItemState)).toEqual([]);
    expect(await testDb.db.select().from(syncOutbox)).toEqual([]);
    expect(await testDb.db.select().from(vocabulary)).toEqual([
      expect.objectContaining({ word: "Personal", scopeType: "user" }),
      expect.objectContaining({ word: "Organization", scopeType: "org" }),
    ]);

    const syncId = "11111111-1111-4111-8111-111111111111";
    pullState.resolve?.({
      collections: [
        {
          collection: "snippet",
          items: [
            {
              collection: "snippet",
              syncId,
              syncVersion: 1,
              payload: { trigger: "sig", content: "late" },
            },
          ],
          cursor: 1,
          hasMore: false,
        },
      ],
    });

    await Effect.runPromise(service.shutdown());
    service = null;
    expect(await testDb.db.select().from(snippets)).toEqual([]);
    expect(await testDb.db.select().from(syncItemState)).toEqual([]);
  });

  it("pauses without deleting data if the supervisor stops before authentication expires", async () => {
    const client = {
      bootstrap: vi.fn(
        (): Effect.Effect<SyncBootstrap> =>
          Effect.succeed({
            scopes: [
              ...USER_BOOTSTRAP_SCOPES,
              organizationBootstrapScope("org-1", true),
            ],
            collections: ["vocabulary", "snippet"],
            maxPushBatch: 100,
            maxPushBytes: 524288,
            pullLimit: 200,
          }),
      ),
      pull: vi.fn(
        (
          _scopeType: "user" | "org",
          _scopeId: string,
          cursors: ReadonlyArray<{
            collection: "vocabulary" | "snippet" | "note";
            cursor: number;
          }>,
        ) =>
          Effect.succeed({
            collections: cursors.map(({ collection, cursor }) => ({
              collection,
              items: [],
              cursor,
              hasMore: false,
            })),
          } satisfies SyncPullPage),
      ),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));
    await testDb.db.insert(vocabulary).values([
      { word: "Personal", scopeType: "user", scopeId: "" },
      { word: "Organization", scopeType: "org", scopeId: "org-1" },
    ]);

    const internal = service as unknown as {
      supervisor: {
        handleEvent: (...args: unknown[]) => Effect.Effect<never>;
      };
    };
    const handleEvent = vi
      .spyOn(internal.supervisor, "handleEvent")
      .mockReturnValueOnce(Effect.interrupt);
    service.wake();
    await vi.waitFor(() => expect(handleEvent).toHaveBeenCalled());

    await auth.expireForTest();

    expect(await testDb.db.select().from(vocabulary)).toEqual([
      expect.objectContaining({ word: "Personal", scopeType: "user" }),
      expect.objectContaining({ word: "Organization", scopeType: "org" }),
    ]);
    expect(await testDb.db.select().from(syncCollectionState)).toHaveLength(7);
    expect(await testDb.db.select().from(syncScopeState)).toHaveLength(2);
  });

  it("retains pending writes and ignores a bootstrap response after authentication expires", async () => {
    await beginUserSyncSession("user-1");
    const row = await createVocabularyWord({
      word: "Keep local",
    });
    const bootstrapState: {
      resolve?: (value: SyncBootstrap) => void;
      interrupted?: boolean;
    } = {};
    const client = {
      bootstrap: vi.fn(() =>
        Effect.callback<SyncBootstrap>((resume) => {
          bootstrapState.resolve = (value) => resume(Effect.succeed(value));
          return Effect.sync(() => {
            bootstrapState.interrupted = true;
          });
        }),
      ),
      pull: vi.fn(),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());

    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledOnce());
    expect(await testDb.db.select().from(syncOutbox)).toHaveLength(1);
    await auth.expireForTest();
    expect(bootstrapState.interrupted).toBe(true);
    expect(await testDb.db.select().from(syncClientState)).toHaveLength(1);
    expect(await testDb.db.select().from(syncCollectionState)).toHaveLength(5);
    expect(await testDb.db.select().from(syncItemState)).toHaveLength(1);
    expect(await testDb.db.select().from(syncOutbox)).toHaveLength(1);
    expect(await testDb.db.select().from(vocabulary)).toEqual([
      expect.objectContaining({ id: row.id, word: "Keep local" }),
    ]);

    bootstrapState.resolve?.({
      scopes: USER_BOOTSTRAP_SCOPES,
      collections: ["vocabulary", "snippet"],
      maxPushBatch: 100,
      maxPushBytes: 524288,
      pullLimit: 200,
    });
    await Effect.runPromise(service.shutdown());
    service = null;

    expect(client.push).not.toHaveBeenCalled();
    expect(client.pull).not.toHaveBeenCalled();
  });

  it("sends both collection cursors on every incremental pull page", async () => {
    const syncId = "22222222-2222-4222-8222-222222222222";
    const client = {
      bootstrap: vi.fn(() =>
        Effect.succeed({
          scopes: USER_BOOTSTRAP_SCOPES,
          collections: ["vocabulary", "snippet"] as Array<
            "vocabulary" | "snippet"
          >,
          maxPushBatch: 100,
          maxPushBytes: 524288,
          pullLimit: 200,
        }),
      ),
      pull: vi.fn(
        (
          _scopeType: "user" | "org",
          _scopeId: string,
          cursors: ReadonlyArray<{
            collection: "vocabulary" | "snippet" | "note";
            cursor: number;
          }>,
        ) =>
          Effect.sync((): SyncPullPage => {
            if (client.pull.mock.calls.length === 1) {
              return {
                collections: [
                  {
                    collection: "vocabulary",
                    items: [
                      {
                        collection: "vocabulary",
                        syncId,
                        syncVersion: 1,
                        payload: { word: "Amical", replacement: null },
                      },
                    ],
                    cursor: 1,
                    hasMore: true,
                  },
                  {
                    collection: "snippet",
                    items: [],
                    cursor: 0,
                    hasMore: false,
                  },
                ],
              };
            }
            return {
              collections: cursors.map(({ collection, cursor }) => ({
                collection,
                items: [],
                cursor,
                hasMore: false,
              })),
            };
          }),
      ),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());

    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));
    expect(client.pull.mock.calls[0][2]).toEqual([
      { collection: "vocabulary", cursor: 0 },
      { collection: "snippet", cursor: 0 },
    ]);
    expect(client.pull.mock.calls[1][2]).toEqual([
      { collection: "vocabulary", cursor: 1 },
      { collection: "snippet", cursor: 0 },
    ]);
  });

  it("refreshes renderers when a later pull page fails", async () => {
    const send = vi.fn();
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValueOnce([
      {
        isDestroyed: () => false,
        webContents: { send },
      } as unknown as BrowserWindow,
    ]);
    const client = {
      bootstrap: vi.fn(() =>
        Effect.succeed({
          scopes: USER_BOOTSTRAP_SCOPES,
          collections: ["vocabulary", "snippet"] as Array<
            "vocabulary" | "snippet"
          >,
          maxPushBatch: 100,
          maxPushBytes: 524288,
          pullLimit: 200,
        }),
      ),
      pull: vi
        .fn()
        .mockReturnValueOnce(
          Effect.succeed({
            collections: [
              {
                collection: "vocabulary",
                items: [
                  {
                    collection: "vocabulary",
                    syncId: "33333333-3333-4333-8333-333333333333",
                    syncVersion: 1,
                    payload: { word: "Amical", replacement: null },
                  },
                ],
                cursor: 1,
                hasMore: true,
              },
              {
                collection: "snippet",
                items: [],
                cursor: 0,
                hasMore: false,
              },
            ],
          } satisfies SyncPullPage),
        )
        .mockReturnValueOnce(
          Effect.fail(
            new CloudNetworkFailure({
              message: "pull failed",
              cause: new Error("pull failed"),
            }),
          ),
        ),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    const itemsChanged = vi.fn();
    service.on("items-changed", itemsChanged);
    await Effect.runPromise(service.initialize());

    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith("settings-sync-updated"),
    );
    expect(itemsChanged).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({
        collection: "vocabulary",
        syncId: "33333333-3333-4333-8333-333333333333",
      }),
    ]);
  });

  it("waits for another wake after a failed attempt", async () => {
    const client = new InMemorySyncClient();
    client.bootstrap
      .mockReturnValueOnce(
        Effect.fail(
          new CloudNetworkFailure({
            message: "offline",
            cause: new Error("offline"),
          }),
        ),
      )
      .mockReturnValueOnce(
        Effect.succeed({
          scopes: USER_BOOTSTRAP_SCOPES,
          collections: ["vocabulary", "snippet"],
          maxPushBatch: 100,
          maxPushBytes: 524288,
          pullLimit: 200,
        }),
      );
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledOnce());

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(client.bootstrap).toHaveBeenCalledOnce();

    service.wake();
    await vi.waitFor(() => expect(client.bootstrap).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
  });

  it("notifies renderers after authentication expires", async () => {
    const send = vi.fn();
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
      {
        isDestroyed: () => false,
        webContents: { send },
      } as unknown as BrowserWindow,
    ]);
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
    send.mockClear();

    await auth.expireForTest();

    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith("settings-sync-updated"),
    );
  });

  it("keeps the original poll phase across token refresh", async () => {
    const run = useFakeEffectTimers();
    const startedAt = Date.now();
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await run(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    const elapsed = Date.now() - startedAt;
    await vi.advanceTimersByTimeAsync(5 * 60_000 - elapsed - 1);
    expect(client.bootstrap).toHaveBeenCalledOnce();

    auth.emit("token-refreshed", AUTH_STATE);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.bootstrap).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.bootstrap).toHaveBeenCalledTimes(3);
  });

  it("uploads 750 ms after the last edit, also for notes", async () => {
    const run = useFakeEffectTimers();
    const client = new InMemorySyncClient(["vocabulary", "snippet", "note"]);
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await run(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    const note = await createNote({ title: "Draft" });
    await vi.advanceTimersByTimeAsync(500);
    typeNote(note.id, "Last edit");
    await vi.advanceTimersByTimeAsync(749);
    expect(client.push).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(client.push).toHaveBeenCalledOnce());
    expect(client.push.mock.calls[0][0]).toMatchObject([
      { syncId: note.id, payload: { body: { content: "Last edit\n" } } },
    ]);
  });

  it("leaves edits during an upload for a later upload", async () => {
    const client = new InMemorySyncClient(["note"]);
    await beginUserSyncSession("user-1");
    const note = await createNote({ title: "Draft" });
    const push = client.push.getMockImplementation()!;
    let saves = 0;
    client.push.mockImplementation((mutations) =>
      push(mutations).pipe(
        Effect.tap(() =>
          Effect.sync(() => typeNote(note.id, `Save ${++saves}`)),
        ),
      ),
    );
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );

    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(saves).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(client.calls).toEqual(["bootstrap", "push", "pull", "push"]);
  });

  it("resets the edit debounce and cancels it on shutdown", async () => {
    const run = useFakeEffectTimers();
    const client = new InMemorySyncClient();
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await run(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());

    const row = await createVocabularyWord({ word: "First" });
    await vi.advanceTimersByTimeAsync(500);
    await updateVocabulary(row.id, { word: "Second" });
    await vi.advanceTimersByTimeAsync(749);
    expect(client.bootstrap).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.bootstrap).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));

    await updateVocabulary(row.id, { word: "Pending at shutdown" });
    await vi.advanceTimersByTimeAsync(0);
    await run(service.shutdown());
    await vi.advanceTimersByTimeAsync(750);

    expect(client.bootstrap).toHaveBeenCalledTimes(2);
    expect(await testDb.db.select().from(syncOutbox)).toEqual([
      expect.objectContaining({ syncId: row.id }),
    ]);
  });

  it("interrupts a pending pull and preserves durable state on shutdown", async () => {
    let pullInterrupted = false;
    const client = {
      bootstrap: vi.fn(() =>
        Effect.succeed({
          scopes: USER_BOOTSTRAP_SCOPES,
          collections: ["vocabulary", "snippet"] as Array<
            "vocabulary" | "snippet"
          >,
          maxPushBatch: 100,
          maxPushBytes: 524288,
          pullLimit: 200,
        }),
      ),
      pull: vi.fn(() =>
        Effect.callback<SyncPullPage>(() =>
          Effect.sync(() => {
            pullInterrupted = true;
          }),
        ),
      ),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
    const row = await createVocabularyWord({ word: "Pending" });

    await Effect.runPromise(service.shutdown());

    expect(pullInterrupted).toBe(true);
    expect(await testDb.db.select().from(syncClientState)).toHaveLength(1);
    expect(await testDb.db.select().from(syncOutbox)).toEqual([
      expect.objectContaining({ syncId: row.id }),
    ]);
  });

  it("coalesces wakes so only one pull is in flight", async () => {
    let concurrentPulls = 0;
    let maxConcurrentPulls = 0;
    const pullState: { release?: () => void } = {};
    const client = {
      bootstrap: vi.fn(() =>
        Effect.succeed({
          scopes: USER_BOOTSTRAP_SCOPES,
          collections: ["vocabulary", "snippet"] as Array<
            "vocabulary" | "snippet"
          >,
          maxPushBatch: 100,
          maxPushBytes: 524288,
          pullLimit: 200,
        }),
      ),
      pull: vi.fn(
        (
          _scopeType: "user" | "org",
          _scopeId: string,
          cursors: ReadonlyArray<{
            collection: "vocabulary" | "snippet" | "note";
            cursor: number;
          }>,
        ) =>
          Effect.gen(function* () {
            concurrentPulls += 1;
            maxConcurrentPulls = Math.max(maxConcurrentPulls, concurrentPulls);
            if (client.pull.mock.calls.length === 1) {
              yield* Effect.callback<void>((resume) => {
                pullState.release = () => resume(Effect.void);
              });
            }
            concurrentPulls -= 1;
            return {
              collections: cursors.map(({ collection, cursor }) => ({
                collection,
                items: [],
                cursor,
                hasMore: false,
              })),
            };
          }),
      ),
      push: vi.fn(),
    };
    service = SettingsSyncService.createForTests(
      auth as unknown as AuthService,
      client,
    );
    await Effect.runPromise(service.initialize());

    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledOnce());
    service.wake();
    service.wake();
    service.wake();
    expect(maxConcurrentPulls).toBe(1);

    pullState.release?.();
    await vi.waitFor(() => expect(client.pull).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(client.pull).toHaveBeenCalledTimes(2);
    expect(maxConcurrentPulls).toBe(1);
  });
});
