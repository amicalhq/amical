import { eq } from "drizzle-orm";
import { Effect, Fiber } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNote } from "../../../src/db/notes";
import {
  notes,
  syncItemState,
  syncOutbox,
  type NoteSyncPayload,
} from "../../../src/db/schema";
import { pauseSyncSession } from "../../../src/db/sync";
import { waitForNoteOnServer } from "../../../src/services/notes/note-on-server";
import { createTestDatabase, type TestDatabase } from "../../helpers/test-db";
import { setTestDatabase } from "../../setup";

const ACCOUNT = "acct_a";
const TIMINGS = {
  checkMs: 5,
  blockedCheckMs: 5,
  firstWakeMs: 40,
  maxWakeMs: 1000,
};
const PAYLOAD: NoteSyncPayload = {
  schemaVersion: 1,
  title: "Meeting",
  icon: null,
  body: { format: "markdown", content: "" },
  createdAtMs: 1,
  updatedAtMs: 1,
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("waitForNoteOnServer", () => {
  let database: TestDatabase;
  let noteId: string;
  let wakes: number;
  let waits: boolean[];

  beforeEach(async () => {
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
    noteId = (await createNote({ title: "Meeting" })).id;
    database.db
      .update(notes)
      .set({ accountId: ACCOUNT })
      .where(eq(notes.id, noteId))
      .run();
    wakes = 0;
    waits = [];
  });
  afterEach(async () => {
    await database.close();
  });

  const identity = () => ({
    scopeType: "user" as const,
    scopeId: ACCOUNT,
    collection: "note" as const,
    syncId: noteId,
  });
  const wait = () =>
    Effect.runFork(
      waitForNoteOnServer(noteId, ACCOUNT, {
        wake: () => wakes++,
        onBlocked: (blocked) => waits.push(blocked),
        timings: TIMINGS,
      }),
    );
  const accept = (payload: NoteSyncPayload | null = PAYLOAD) =>
    database.db
      .insert(syncItemState)
      .values({
        ...identity(),
        acceptedSyncVersion: 3,
        acceptedPayload: payload,
      })
      .run();
  const queue = (blockedReason: string | null = null) =>
    database.db
      .insert(syncOutbox)
      .values({
        ...identity(),
        desiredPayload: PAYLOAD,
        desiredSequence: 1,
        blockedReason,
      })
      .run();
  const isDone = (fiber: Fiber.Fiber<void>) => fiber.pollUnsafe() !== undefined;

  it("ends at once for a note that the server has, also with an edit that waits", async () => {
    accept();
    queue();
    await Effect.runPromise(Fiber.join(wait()));
    expect(wakes).toBe(0);
    expect(waits).toEqual([]);
  });

  it("asks sync at once and then with backoff, and ends at the acknowledgement", async () => {
    queue();
    const fiber = wait();
    await sleep(20);
    expect(wakes).toBe(1);
    await sleep(150);
    // At 0, 40 and 120 ms; the next at 280 ms.
    expect(wakes).toBe(3);
    expect(isDone(fiber)).toBe(false);
    expect(new Set(waits)).toEqual(new Set([false]));
    accept();
    await Effect.runPromise(Fiber.join(fiber));
  });

  it("waits for a note from before the sign-in, which the next sync links to the account", async () => {
    database.db
      .update(notes)
      .set({ accountId: null })
      .where(eq(notes.id, noteId))
      .run();
    const fiber = wait();
    await sleep(20);
    expect(wakes).toBe(1);
    expect(waits.at(-1)).toBe(false);
    accept();
    await Effect.runPromise(Fiber.join(fiber));
  });

  it("does not ask sync for a note that the server refuses, and goes on after an edit", async () => {
    queue("too_large");
    const fiber = wait();
    await sleep(30);
    expect(wakes).toBe(0);
    expect(waits.at(-1)).toBe(true);
    // An edit removes the block.
    database.db.update(syncOutbox).set({ blockedReason: null }).run();
    await sleep(30);
    expect(wakes).toBe(1);
    accept();
    await Effect.runPromise(Fiber.join(fiber));
  });

  it("is blocked by a note of an old format or of another account", async () => {
    database.db
      .update(notes)
      .set({ contentFormat: "lexical" })
      .where(eq(notes.id, noteId))
      .run();
    let fiber = wait();
    await sleep(20);
    expect(waits.at(-1)).toBe(true);
    await Effect.runPromise(Fiber.interrupt(fiber));

    database.db
      .update(notes)
      .set({ contentFormat: "markdown-v1", accountId: "acct_b" })
      .where(eq(notes.id, noteId))
      .run();
    fiber = wait();
    await sleep(20);
    expect(waits.at(-1)).toBe(true);
    expect(wakes).toBe(0);
    await Effect.runPromise(Fiber.interrupt(fiber));
  });

  it("ends when only the server can say more: the note is deleted there, or not here", async () => {
    accept(null);
    await Effect.runPromise(Fiber.join(wait()));
    database.db.delete(syncItemState).run();
    database.db.delete(notes).where(eq(notes.id, noteId)).run();
    await Effect.runPromise(Fiber.join(wait()));
    expect(wakes).toBe(0);
  });

  it("waits while the server has the note as deleted and an edit of this device waits", async () => {
    accept(null);
    queue();
    const fiber = wait();
    await sleep(20);
    expect(isDone(fiber)).toBe(false);
    expect(wakes).toBe(1);
    await Effect.runPromise(Fiber.interrupt(fiber));
  });
});
