import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import {
  snippets,
  syncClientState,
  syncCollectionState,
  syncItemState,
  syncOutbox,
  vocabulary,
} from "../../src/db/schema";
import {
  adoptVisibleRows,
  applyPullPages,
  applyPushResults,
  beginUserSyncSession,
  capturePushHeads as capture,
  getPullCursors,
  pauseSyncSession,
  recordLocalSyncMutation,
  type CanonicalSyncItem,
  type SyncContext,
} from "../../src/db/sync";
import {
  bulkImportVocabulary,
  createVocabularyWord,
  updateVocabulary,
} from "../../src/db/vocabulary";
import { updateSettingsSection } from "../../src/db/app-settings";
import { clearUserData } from "../../src/db/user-data";
import { createSnippet, updateSnippet } from "../../src/db/snippets";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { setTestDatabase } from "../setup";

type DesktopDatabase = typeof import("../../src/db").db;

const capturePushHeads = async (...args: Parameters<typeof capture>) =>
  (await capture(...args)).heads;

async function applyPullPage(
  fence: SyncContext,
  items: CanonicalSyncItem[],
  cursor: number,
  database: DesktopDatabase,
) {
  const collection = items[0]?.collection;
  if (!collection || items.some((item) => item.collection !== collection)) {
    throw new Error("Test pull page must contain exactly one collection");
  }
  return applyPullPages(fence, [{ collection, items, cursor }], database);
}

describe("settings sync durable store", () => {
  let testDb: TestDatabase;
  let database: DesktopDatabase;

  beforeEach(async () => {
    pauseSyncSession();
    testDb = await createTestDatabase();
    database = testDb.db as unknown as DesktopDatabase;
    setTestDatabase(database);
  });

  afterEach(async () => {
    pauseSyncSession();
    await testDb.close();
  });

  it("stores independent cursors for collection pull blocks", async () => {
    const fence = await beginUserSyncSession("user-1", database);

    expect(
      await applyPullPages(
        fence,
        [
          {
            collection: "vocabulary",
            items: [
              {
                collection: "vocabulary",
                syncId: "01010101-0101-4101-8101-010101010101",
                syncVersion: 4,
                payload: { word: "Amical", replacement: null },
              },
            ],
            cursor: 4,
          },
          {
            collection: "snippet",
            items: [
              {
                collection: "snippet",
                syncId: "02020202-0202-4202-8202-020202020202",
                syncVersion: 7,
                payload: { trigger: "sig", content: "Regards" },
              },
            ],
            cursor: 7,
          },
        ],
        database,
      ),
    ).toMatchObject([{ collection: "vocabulary" }, { collection: "snippet" }]);

    expect(await getPullCursors(fence, undefined, database)).toEqual([
      { collection: "vocabulary", cursor: 4 },
      { collection: "snippet", cursor: 7 },
      { collection: "note", cursor: 0 },
    ]);
  });

  it("keeps signed-out edits local and adopts them on login", async () => {
    const [row] = await database
      .insert(vocabulary)
      .values({ word: "Amical" })
      .returning();

    database.transaction((tx) => {
      recordLocalSyncMutation(tx, "vocabulary", row.id, {
        word: row.word,
        replacement: null,
      });
    });
    expect(await database.select().from(syncOutbox)).toEqual([]);

    const fence = await beginUserSyncSession("user-1", database);
    await adoptVisibleRows(fence, database);

    const [sidecar] = await database.select().from(syncItemState);
    const [pending] = await database.select().from(syncOutbox);
    expect(sidecar).toMatchObject({
      scopeType: "user",
      scopeId: "user-1",
      collection: "vocabulary",
      syncId: row.id,
      acceptedSyncVersion: null,
    });
    expect(pending).toMatchObject({
      syncId: sidecar.syncId,
      desiredPayload: { word: "Amical", replacement: null },
      desiredBaseSyncVersion: null,
      desiredSequence: 1,
      headPresent: false,
    });
  });

  it("enqueues authenticated vocabulary imports through the bulk path", async () => {
    await beginUserSyncSession("user-1", database);

    const created = await bulkImportVocabulary([
      { word: "Alpha" },
      { word: "Beta" },
    ]);

    expect(created).toHaveLength(2);
    expect(await database.select().from(syncItemState)).toHaveLength(2);
    expect(await database.select().from(syncOutbox)).toHaveLength(2);
  });

  it("queues writes after login before the sync session starts", async () => {
    clearUserData();
    await updateSettingsSection("auth", {
      isAuthenticated: true,
      idToken: "id-token",
      accessToken: "access-token",
      refreshToken: "refresh-token",
      expiresAt: Date.now() + 60_000,
      userInfo: { sub: "user-1" },
    });
    expect(await database.select().from(syncClientState)).toEqual([]);

    const word = await createVocabularyWord({ word: "Amical" });
    const snippet = await createSnippet({ trigger: "sig", content: "Regards" });
    const imported = await bulkImportVocabulary([{ word: "Elgato" }]);
    const pending = await database.select().from(syncOutbox);
    expect(pending).toMatchObject([
      { scopeId: "user-1", syncId: word.id, desiredSequence: 1 },
      { scopeId: "user-1", syncId: snippet.id, desiredSequence: 2 },
      { scopeId: "user-1", syncId: imported[0].id, desiredSequence: 3 },
    ]);

    const fence = await beginUserSyncSession("user-1", database);
    await adoptVisibleRows(fence, database);
    expect(await database.select().from(syncOutbox)).toEqual(pending);
  });

  it("rolls back domain writes when sync mutation recording fails", async () => {
    await beginUserSyncSession("user-1", database);
    testDb.db.$client.exec(
      "CREATE TRIGGER fail_outbox BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT, 'outbox failed'); END;",
    );

    await expect(
      createSnippet({ trigger: "sig", content: "Regards" }),
    ).rejects.toThrow("outbox failed");

    expect(await database.select().from(snippets)).toEqual([]);
    expect(await database.select().from(syncItemState)).toEqual([]);
  });

  it("clears a vocabulary replacement when it is set to null", async () => {
    await beginUserSyncSession("user-1", database);
    const row = await createVocabularyWord({
      word: "teh",
      replacementWord: "the",
    });

    await updateVocabulary(row.id, { replacementWord: null });

    expect(await database.select().from(vocabulary)).toEqual([
      expect.objectContaining({ id: row.id, replacementWord: null }),
    ]);
    expect(await database.select().from(syncOutbox)).toEqual([
      expect.objectContaining({
        syncId: row.id,
        desiredPayload: { word: "teh", replacement: null },
      }),
    ]);
  });

  it("accepts a changed canonical payload at the same server version", async () => {
    const fence = await beginUserSyncSession("user-1", database);
    const syncId = "89898989-8989-4989-8989-898989898989";
    await applyPullPage(
      fence,
      [
        {
          collection: "snippet",
          syncId,
          syncVersion: 1,
          payload: { trigger: "sig", content: "Original" },
        },
      ],
      1,
      database,
    );

    await applyPullPage(
      fence,
      [
        {
          collection: "snippet",
          syncId,
          syncVersion: 1,
          payload: { trigger: "sig", content: "Canonical" },
        },
      ],
      1,
      database,
    );

    expect((await database.select().from(snippets))[0].content).toBe(
      "Canonical",
    );
    expect((await database.select().from(syncItemState))[0]).toMatchObject({
      acceptedSyncVersion: 1,
      acceptedPayload: { trigger: "sig", content: "Canonical" },
    });
  });

  it("retains a pending local edit when same-version canonical state changes", async () => {
    const fence = await beginUserSyncSession("user-1", database);
    const syncId = "90909090-9090-4090-9090-909090909090";
    await applyPullPage(
      fence,
      [
        {
          collection: "snippet",
          syncId,
          syncVersion: 1,
          payload: { trigger: "sig", content: "Original" },
        },
      ],
      1,
      database,
    );
    const [row] = await database.select().from(snippets);
    database.transaction((tx) => {
      tx.update(snippets)
        .set({ content: "Local edit" })
        .where(eq(snippets.id, row.id))
        .run();
      recordLocalSyncMutation(tx, "snippet", row.id, {
        trigger: "sig",
        content: "Local edit",
      });
    });

    await applyPullPage(
      fence,
      [
        {
          collection: "snippet",
          syncId,
          syncVersion: 1,
          payload: { trigger: "sig", content: "Canonical" },
        },
      ],
      1,
      database,
    );

    expect((await database.select().from(snippets))[0].content).toBe(
      "Local edit",
    );
    expect(await database.select().from(syncOutbox)).toHaveLength(1);
    expect((await database.select().from(syncItemState))[0]).toMatchObject({
      acceptedSyncVersion: 1,
      acceptedPayload: { trigger: "sig", content: "Canonical" },
    });
  });

  it("freezes a head and chains a newer tail from that exact base", async () => {
    const [row] = await database
      .insert(vocabulary)
      .values({ word: "B" })
      .returning();
    const fence = await beginUserSyncSession("user-1", database);
    await adoptVisibleRows(fence, database);

    const [head] = await capturePushHeads(fence, database);
    expect(head).toMatchObject({
      headPayload: { word: "B", replacement: null },
      headExpectedSyncVersion: null,
      headSequence: 1,
    });

    database.transaction((tx) => {
      tx.update(vocabulary)
        .set({ word: "C" })
        .where(eq(vocabulary.id, row.id))
        .run();
      recordLocalSyncMutation(tx, "vocabulary", row.id, {
        word: "C",
        replacement: null,
      });
    });
    database.transaction((tx) => {
      tx.update(vocabulary)
        .set({ word: "D" })
        .where(eq(vocabulary.id, row.id))
        .run();
      recordLocalSyncMutation(tx, "vocabulary", row.id, {
        word: "D",
        replacement: null,
      });
    });
    const [laterRow] = await database
      .insert(snippets)
      .values({ trigger: "later", content: "Later" })
      .returning();
    database.transaction((tx) => {
      recordLocalSyncMutation(tx, "snippet", laterRow.id, {
        trigger: "later",
        content: "Later",
      });
    });

    let [pending] = await database
      .select()
      .from(syncOutbox)
      .where(eq(syncOutbox.syncId, head.syncId));
    expect(pending).toMatchObject({
      desiredPayload: { word: "D", replacement: null },
      desiredBaseSyncVersion: null,
      desiredSequence: 2,
      desiredParentHeadSequence: 1,
      desiredParentSyncVersion: null,
      headPayload: { word: "B", replacement: null },
      headExpectedSyncVersion: null,
      headSequence: 1,
    });
    expect(await capturePushHeads(fence, database)).toEqual([head]);

    await applyPushResults(
      fence,
      [head],
      [
        {
          status: "ok",
          syncId: head.syncId,
          syncVersion: 1,
          applied: true,
        },
      ],
      database,
    );

    [pending] = await database
      .select()
      .from(syncOutbox)
      .where(eq(syncOutbox.syncId, head.syncId));
    expect(pending).toMatchObject({
      desiredPayload: { word: "D", replacement: null },
      desiredBaseSyncVersion: null,
      desiredSequence: 2,
      desiredParentHeadSequence: 1,
      desiredParentSyncVersion: 1,
      headPresent: false,
    });

    const [tailHead, laterHead] = await capturePushHeads(fence, database);
    expect(tailHead).toMatchObject({
      headPayload: { word: "D", replacement: null },
      headExpectedSyncVersion: 1,
      headSequence: 2,
    });
    expect(laterHead).toMatchObject({
      headPayload: { trigger: "later", content: "Later" },
      headExpectedSyncVersion: null,
      headSequence: 3,
    });
  });

  it("applies divergent newer canonical state without rebasing pending work", async () => {
    const fence = await beginUserSyncSession("user-1", database);
    const syncId = "11111111-1111-4111-8111-111111111111";
    expect(
      await applyPullPage(
        fence,
        [
          {
            collection: "snippet",
            syncId,
            syncVersion: 1,
            payload: { trigger: "sig", content: "Server A" },
          },
        ],
        1,
        database,
      ),
    ).toMatchObject([{ collection: "snippet", syncId }]);

    const [row] = await database.select().from(snippets);
    database.transaction((tx) => {
      tx.update(snippets)
        .set({ content: "Local B" })
        .where(eq(snippets.id, row.id))
        .run();
      recordLocalSyncMutation(tx, "snippet", row.id, {
        trigger: "sig",
        content: "Local B",
      });
    });
    expect(await database.select().from(syncOutbox)).toHaveLength(1);

    await applyPullPage(
      fence,
      [
        {
          collection: "snippet",
          syncId,
          syncVersion: 2,
          payload: { trigger: "sig", content: "Server C" },
        },
      ],
      2,
      database,
    );

    expect(await database.select().from(syncOutbox)).toEqual([]);
    expect((await database.select().from(snippets))[0].content).toBe(
      "Server C",
    );
    expect((await database.select().from(syncItemState))[0]).toMatchObject({
      acceptedSyncVersion: 2,
      acceptedPayload: { trigger: "sig", content: "Server C" },
    });
  });

  it("clears a head when a version conflict repeats an accepted canonical", async () => {
    const fence = await beginUserSyncSession("user-1", database);
    const syncId = "44444444-4444-4444-8444-444444444444";
    await applyPullPage(
      fence,
      [
        {
          collection: "snippet",
          syncId,
          syncVersion: 1,
          payload: { trigger: "sig", content: "A" },
        },
      ],
      1,
      database,
    );
    const [row] = await database.select().from(snippets);
    database.transaction((tx) => {
      tx.update(snippets)
        .set({ content: "B" })
        .where(eq(snippets.id, row.id))
        .run();
      recordLocalSyncMutation(tx, "snippet", row.id, {
        trigger: "sig",
        content: "B",
      });
    });
    const [head] = await capturePushHeads(fence, database);

    // Models a canonical sidecar advanced by a sibling duplicate-conflict
    // response while this item's own frozen head was still in flight.
    await database
      .update(syncItemState)
      .set({
        acceptedSyncVersion: 2,
        acceptedPayload: { trigger: "sig", content: "C" },
      })
      .where(eq(syncItemState.syncId, syncId));

    await applyPushResults(
      fence,
      [head],
      [
        {
          status: "conflict",
          reason: "version_conflict",
          syncId,
          canonical: {
            collection: "snippet",
            syncId,
            syncVersion: 2,
            payload: { trigger: "sig", content: "C" },
          },
        },
      ],
      database,
    );

    expect(await database.select().from(syncOutbox)).toEqual([]);
    expect((await database.select().from(snippets))[0].content).toBe("C");
  });

  it("accepts a same-version canonical conflict and discards the rejected edit", async () => {
    const fence = await beginUserSyncSession("user-1", database);
    const syncId = "45454545-4545-4545-8545-454545454545";
    await applyPullPage(
      fence,
      [
        {
          collection: "snippet",
          syncId,
          syncVersion: 1,
          payload: { trigger: "sig", content: "A" },
        },
      ],
      1,
      database,
    );
    const [row] = await database.select().from(snippets);
    database.transaction((tx) => {
      tx.update(snippets)
        .set({ content: "B" })
        .where(eq(snippets.id, row.id))
        .run();
      recordLocalSyncMutation(tx, "snippet", row.id, {
        trigger: "sig",
        content: "B",
      });
    });
    const [head] = await capturePushHeads(fence, database);

    await applyPushResults(
      fence,
      [head],
      [
        {
          status: "conflict",
          reason: "version_conflict",
          syncId,
          canonical: {
            collection: "snippet",
            syncId,
            syncVersion: 1,
            payload: { trigger: "sig", content: "C" },
          },
        },
      ],
      database,
    );

    expect(await database.select().from(syncOutbox)).toEqual([]);
    expect((await database.select().from(snippets))[0].content).toBe("C");
    expect((await database.select().from(syncItemState))[0]).toMatchObject({
      acceptedSyncVersion: 1,
      acceptedPayload: { trigger: "sig", content: "C" },
    });
  });

  it("orders a delete before recreating the same key with a new identity", async () => {
    const fence = await beginUserSyncSession("user-1", database);
    const syncId = "55555555-5555-4555-8555-555555555555";
    await applyPullPage(
      fence,
      [
        {
          collection: "snippet",
          syncId,
          syncVersion: 1,
          payload: { trigger: "sig", content: "original" },
        },
      ],
      1,
      database,
    );
    const [original] = await database.select().from(snippets);
    database.transaction((tx) => {
      recordLocalSyncMutation(tx, "snippet", original.id, null);
      tx.delete(snippets).where(eq(snippets.id, original.id)).run();
    });

    const [recreated] = await database
      .insert(snippets)
      .values({ trigger: "sig", content: "recreated" })
      .returning();
    await adoptVisibleRows(fence, database);

    const sidecars = await database.select().from(syncItemState);
    expect(sidecars).toHaveLength(2);
    const recreatedSidecar = sidecars.find(
      (sidecar) => sidecar.syncId === recreated.id,
    );
    expect(recreatedSidecar?.syncId).toBe(recreated.id);
    expect(recreated.id).not.toBe(syncId);

    const heads = await capturePushHeads(fence, database);
    expect(heads).toEqual([
      expect.objectContaining({
        syncId,
        headPayload: null,
        headExpectedSyncVersion: 1,
        headSequence: 1,
      }),
      expect.objectContaining({
        syncId: recreatedSidecar?.syncId,
        headPayload: { trigger: "sig", content: "recreated" },
        headExpectedSyncVersion: null,
        headSequence: 2,
      }),
    ]);
  });

  describe("upload order of changes that share a name", () => {
    const FIRST_ID = "77777777-7777-4777-8777-777777777777";
    const SECOND_ID = "88888888-8888-4888-8888-888888888888";
    const uploads = async (fence: SyncContext) =>
      (await capturePushHeads(fence, database)).map(
        ({ syncId, headPayload }) => [
          syncId,
          (headPayload as { trigger: string } | null)?.trigger ?? null,
        ],
      );

    async function signInWithItems() {
      const fence = await beginUserSyncSession("user-1", database);
      const items = [
        { syncId: FIRST_ID, trigger: "work" },
        { syncId: SECOND_ID, trigger: "addr" },
      ].map(({ syncId, trigger }, index) => ({
        collection: "snippet" as const,
        syncId,
        syncVersion: index + 1,
        payload: { trigger, content: "text" },
      }));
      await applyPullPage(fence, items, 2, database);
      return fence;
    }

    it("sends the change that gives up a name before the one that takes it", async () => {
      const fence = await signInWithItems();
      await updateSnippet(FIRST_ID, { content: "edited first" });
      await updateSnippet(SECOND_ID, { trigger: "home" });
      await updateSnippet(FIRST_ID, { trigger: "addr" });

      expect(await uploads(fence)).toEqual([
        [SECOND_ID, "home"],
        [FIRST_ID, "addr"],
      ]);
    });

    it("sends both sides of a swap first, so that they are in one push", async () => {
      const fence = await signInWithItems();
      const other = await createSnippet({ trigger: "other", content: "text" });
      await updateSnippet(FIRST_ID, { trigger: "temporary" });
      await updateSnippet(SECOND_ID, { trigger: "work" });
      await updateSnippet(FIRST_ID, { trigger: "addr" });

      expect(await uploads(fence)).toEqual([
        [SECOND_ID, "work"],
        [FIRST_ID, "addr"],
        [other.id, "other"],
      ]);
    });

    it("keeps a change back until the item that has the name uploads its rename", async () => {
      const fence = await signInWithItems();
      await updateSnippet(SECOND_ID, { content: "edited" });
      const captured = await capturePushHeads(fence, database);
      await updateSnippet(FIRST_ID, { content: "edited" });
      await updateSnippet(SECOND_ID, { trigger: "home" });
      await updateSnippet(FIRST_ID, { trigger: "addr" });

      expect(await uploads(fence)).toEqual([[SECOND_ID, "addr"]]);

      await applyPushResults(
        fence,
        captured,
        [{ status: "ok", syncId: SECOND_ID, syncVersion: 3, applied: true }],
        database,
      );
      expect(await uploads(fence)).toEqual([
        [SECOND_ID, "home"],
        [FIRST_ID, "addr"],
      ]);
    });
  });

  describe("when another item takes the name of a waiting rename", () => {
    const RENAMED_ID = "77777777-7777-4777-8777-777777777777";
    const OTHER_ID = "88888888-8888-4888-8888-888888888888";
    const EDITED_ID = "99999999-9999-4999-8999-999999999999";
    const item = (
      syncId: string,
      syncVersion: number,
      trigger: string | null,
    ): CanonicalSyncItem => ({
      collection: "snippet",
      syncId,
      syncVersion,
      payload: trigger === null ? null : { trigger, content: syncId },
    });
    const triggers = () =>
      database
        .select({ id: snippets.id, trigger: snippets.trigger })
        .from(snippets)
        .orderBy(snippets.trigger)
        .all();

    async function renameAndPull() {
      const fence = await beginUserSyncSession("user-1", database);
      await applyPullPage(fence, [item(RENAMED_ID, 1, "work")], 1, database);
      await updateSnippet(RENAMED_ID, { trigger: "addr" });
      await applyPullPage(fence, [item(OTHER_ID, 2, "addr")], 2, database);
      return fence;
    }

    it("keeps the rename and uploads it", async () => {
      const fence = await renameAndPull();

      expect(triggers()).toEqual([{ id: RENAMED_ID, trigger: "addr" }]);
      const heads = await capturePushHeads(fence, database);
      expect(heads).toMatchObject([
        {
          syncId: RENAMED_ID,
          headPayload: { trigger: "addr" },
          headExpectedSyncVersion: 1,
        },
      ]);

      await applyPushResults(
        fence,
        heads,
        [{ status: "ok", syncId: RENAMED_ID, syncVersion: 4, applied: true }],
        database,
      );
      await applyPullPage(
        fence,
        [item(OTHER_ID, 3, null), item(RENAMED_ID, 4, "addr")],
        4,
        database,
      );
      expect(triggers()).toEqual([{ id: RENAMED_ID, trigger: "addr" }]);
    });

    it("shows the other item if the server refuses the rename", async () => {
      const fence = await renameAndPull();
      const heads = await capturePushHeads(fence, database);
      const server = item(RENAMED_ID, 3, "office");
      await applyPushResults(
        fence,
        heads,
        [
          {
            status: "conflict",
            reason: "version_conflict",
            syncId: RENAMED_ID,
            canonical: server,
          },
        ],
        database,
      );
      expect(await applyPullPage(fence, [server], 3, database)).toEqual([
        { collection: "snippet", syncId: OTHER_ID },
      ]);

      expect(triggers()).toEqual([
        { id: OTHER_ID, trigger: "addr" },
        { id: RENAMED_ID, trigger: "office" },
      ]);
    });

    it("shows only the newest of two hidden items with one name", async () => {
      const fence = await renameAndPull();
      await applyPullPage(fence, [item(EDITED_ID, 3, "home")], 3, database);
      await updateSnippet(EDITED_ID, { content: "edited" });
      const heads = await capturePushHeads(fence, database);
      // On the server, the edited item took the name from the hidden one. The
      // delete of the hidden one is not in the next page yet.
      const server = new Map([
        [RENAMED_ID, item(RENAMED_ID, 4, "office")],
        [EDITED_ID, item(EDITED_ID, 6, "addr")],
      ]);
      const ordered = heads.toSorted((left) =>
        left.syncId === EDITED_ID ? -1 : 1,
      );
      await applyPushResults(
        fence,
        ordered,
        ordered.map(({ syncId }) => ({
          status: "conflict",
          reason: "version_conflict",
          syncId,
          canonical: server.get(syncId)!,
        })),
        database,
      );
      await applyPullPage(fence, [server.get(RENAMED_ID)!], 4, database);

      expect(triggers()).toEqual([
        { id: EDITED_ID, trigger: "addr" },
        { id: RENAMED_ID, trigger: "office" },
      ]);
    });
  });

  it("retains tombstone identity after a physical local delete", async () => {
    const fence = await beginUserSyncSession("user-1", database);
    const syncId = "22222222-2222-4222-8222-222222222222";
    await applyPullPage(
      fence,
      [
        {
          collection: "vocabulary",
          syncId,
          syncVersion: 1,
          payload: { word: "delete-me", replacement: null },
        },
      ],
      1,
      database,
    );
    const [row] = await database.select().from(vocabulary);

    database.transaction((tx) => {
      recordLocalSyncMutation(tx, "vocabulary", row.id, null);
      tx.delete(vocabulary).where(eq(vocabulary.id, row.id)).run();
    });
    const [head] = await capturePushHeads(fence, database);
    await applyPushResults(
      fence,
      [head],
      [
        {
          status: "ok",
          syncId,
          syncVersion: 2,
          applied: true,
        },
      ],
      database,
    );

    expect(await database.select().from(vocabulary)).toEqual([]);
    expect(await database.select().from(syncOutbox)).toEqual([]);
    expect((await database.select().from(syncItemState))[0]).toMatchObject({
      syncId,
      acceptedSyncVersion: 2,
      acceptedPayload: null,
    });
  });

  it("uses permanent-head cleanup for duplicate-key conflicts", async () => {
    await database
      .insert(snippets)
      .values({ trigger: "sig", content: "Local" });
    const fence = await beginUserSyncSession("user-1", database);
    await adoptVisibleRows(fence, database);
    const [head] = await capturePushHeads(fence, database);
    const winnerSyncId = "33333333-3333-4333-8333-333333333333";

    await applyPushResults(
      fence,
      [head],
      [
        {
          status: "conflict",
          reason: "duplicate_key_conflict",
          syncId: head.syncId,
          canonical: null,
          conflictingItem: {
            collection: "snippet",
            syncId: winnerSyncId,
            syncVersion: 1,
            payload: { trigger: "sig", content: "Server" },
          },
        },
      ],
      database,
    );

    expect(await database.select().from(syncOutbox)).toEqual([]);
    const [canonicalRow] = await database.select().from(snippets);
    expect(canonicalRow).toMatchObject({
      trigger: "sig",
      content: "Server",
    });
    const sidecars = await database.select().from(syncItemState);
    expect(
      sidecars.find((sidecar) => sidecar.syncId === head.syncId),
    ).toMatchObject({
      acceptedSyncVersion: null,
      acceptedPayload: null,
    });
    expect(
      sidecars.find((sidecar) => sidecar.syncId === winnerSyncId),
    ).toMatchObject({
      acceptedSyncVersion: 1,
      acceptedPayload: { trigger: "sig", content: "Server" },
    });
    expect(canonicalRow.id).toBe(winnerSyncId);
  });

  it("keeps a newer tail after its head loses a duplicate-key conflict", async () => {
    const [row] = await database
      .insert(snippets)
      .values({ trigger: "sig", content: "Local A" })
      .returning();
    const fence = await beginUserSyncSession("user-1", database);
    await adoptVisibleRows(fence, database);
    const [head] = await capturePushHeads(fence, database);

    database.transaction((tx) => {
      tx.update(snippets)
        .set({ content: "Local B" })
        .where(eq(snippets.id, row.id))
        .run();
      recordLocalSyncMutation(tx, "snippet", row.id, {
        trigger: "sig",
        content: "Local B",
      });
    });

    const winnerSyncId = "66666666-6666-4666-8666-666666666666";
    await applyPushResults(
      fence,
      [head],
      [
        {
          status: "conflict",
          reason: "duplicate_key_conflict",
          syncId: head.syncId,
          canonical: null,
          conflictingItem: {
            collection: "snippet",
            syncId: winnerSyncId,
            syncVersion: 1,
            payload: { trigger: "sig", content: "Server" },
          },
        },
      ],
      database,
    );

    expect((await database.select().from(snippets))[0]).toMatchObject({
      trigger: "sig",
      content: "Local B",
    });
    expect((await database.select().from(syncOutbox))[0]).toMatchObject({
      syncId: head.syncId,
      desiredPayload: { trigger: "sig", content: "Local B" },
      desiredBaseSyncVersion: null,
      desiredSequence: 2,
      desiredParentHeadSequence: null,
      desiredParentSyncVersion: null,
      headPresent: false,
    });

    const [tailHead] = await capturePushHeads(fence, database);
    expect(tailHead).toMatchObject({
      syncId: head.syncId,
      headPayload: { trigger: "sig", content: "Local B" },
      headExpectedSyncVersion: null,
      headSequence: 2,
    });
  });

  it("ignores old responses and never adopts wiped rows into the next account", async () => {
    const [row] = await database
      .insert(snippets)
      .values({ trigger: "x", content: "device" })
      .returning();
    const userOne = await beginUserSyncSession("user-1", database);
    await adoptVisibleRows(userOne, database);
    const [oldHead] = await capturePushHeads(userOne, database);

    pauseSyncSession();
    clearUserData();
    const userTwo = await beginUserSyncSession("user-2", database);
    await adoptVisibleRows(userTwo, database);
    expect(await database.select().from(syncOutbox)).toEqual([]);
    expect(await database.select().from(snippets)).toEqual([]);
    const newRow = await createSnippet({
      trigger: "x",
      content: "New account",
    });

    expect(
      await applyPushResults(
        userOne,
        [oldHead],
        [
          {
            status: "ok",
            syncId: oldHead.syncId,
            syncVersion: 1,
            applied: true,
          },
        ],
        database,
      ),
    ).toBeNull();

    const outboxes = await database.select().from(syncOutbox);
    expect(outboxes.map((pending) => pending.scopeId)).toEqual(["user-2"]);
    const [userTwoHead] = await capturePushHeads(userTwo, database);
    expect(userTwoHead.accountId).toBe("user-2");
    expect(userTwoHead.syncId).toBe(newRow.id);
    expect(newRow.id).not.toBe(row.id);

    const [client] = await database.select().from(syncClientState);
    const cursors = await database
      .select()
      .from(syncCollectionState)
      .where(eq(syncCollectionState.scopeId, "user-2"));
    expect(client.lastOutboxSequence).toBe(1);
    expect(cursors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ collection: "vocabulary", cursor: 0 }),
        expect.objectContaining({ collection: "snippet", cursor: 0 }),
      ]),
    );
    expect((await database.select().from(snippets))[0].id).toBe(newRow.id);
  });
});
