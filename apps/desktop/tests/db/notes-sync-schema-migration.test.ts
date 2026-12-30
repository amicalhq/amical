import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEntityId } from "@amical/types";
import { getTableColumns, sql } from "drizzle-orm";
import { migrateDatabase } from "@/db/migrate";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import * as Y from "yjs";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { legacyVocabularyColumns } from "../helpers/legacy-vocabulary";
import { setTestDatabase } from "../setup";
import { markdownOf } from "../helpers/note-docs";
import { loadNoteBody } from "@/db/note-body";
import {
  notes,
  yjsUpdates,
  vocabulary,
  snippets,
  syncOutbox,
  syncItemState,
  syncCollectionState,
} from "@/db/schema";
import { noteSyncPayload } from "@/db/settings-sync/notes";

const migrations = join(process.cwd(), "src/db/migrations");
const journal = JSON.parse(
  readFileSync(join(migrations, "meta/_journal.json"), "utf8"),
);
/** The owner column had this name before migration 27. */
const legacyNoteColumns = {
  ...getTableColumns(notes),
  userId: sql<string | null>`account_id`,
};
const NOTE_ID = /^nt_[a-z][a-z0-9]{23}$/;
let testDb: TestDatabase;
let folder: string;
let update: Buffer;

function copyMigrations(lastIndex: number) {
  const entries = journal.entries.slice(0, lastIndex + 1);
  writeFileSync(
    join(folder, "meta/_journal.json"),
    JSON.stringify({ ...journal, entries }),
  );
  for (const entry of entries)
    writeFileSync(
      join(folder, `${entry.tag}.sql`),
      readFileSync(join(migrations, `${entry.tag}.sql`)),
    );
}

beforeEach(async () => {
  testDb = await createTestDatabase({ skipMigrations: true });
  setTestDatabase(testDb.db);
  folder = mkdtempSync(join(tmpdir(), "amical-note-migration-"));
  mkdirSync(join(folder, "meta"));
  copyMigrations(10);
  migrateDatabase(testDb.db, { migrationsFolder: folder });
  testDb.db.$client
    .prepare("INSERT INTO vocabulary (id, word) VALUES (?, ?)")
    .run("11111111-1111-4111-8111-111111111111", "Existing word");
  testDb.db
    .insert(snippets)
    .values({
      id: "22222222-2222-4222-8222-222222222222",
      trigger: "existing",
      content: "Existing content",
    })
    .run();
  const doc = new Y.Doc();
  doc.getText("content").insert(
    0,
    JSON.stringify({
      root: {
        type: "root",
        children: [
          {
            type: "paragraph",
            children: [{ type: "text", text: "Preserved body", format: 0 }],
          },
        ],
      },
    }),
  );
  update = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  testDb.db.$client
    .prepare(
      "INSERT INTO notes (id, title, content, icon, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(42, "Existing", "stale SQL body", "🌻", 1000, 2000);
  testDb.db.$client
    .prepare(
      "INSERT INTO notes (id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(43, "Other note", "", 3000, 4000);
  testDb.db.$client
    .prepare(
      "INSERT INTO yjs_updates (id, note_id, update_data, created_at) VALUES (?, ?, ?, ?)",
    )
    .run(7, 42, update, 1234);
});
afterEach(async () => {
  await testDb.close();
  rmSync(folder, { recursive: true, force: true });
});

it("upgrades integer IDs before Markdown and sync, retaining Yjs data and its foreign keys", () => {
  const oldVocabulary = testDb.db
    .select(legacyVocabularyColumns)
    .from(vocabulary)
    .all();
  const oldSnippets = testDb.db.select().from(snippets).all();
  migrateDatabase(testDb.db, { migrationsFolder: migrations });
  expect(testDb.db.select().from(vocabulary).all()).toEqual(
    oldVocabulary.map((row) => ({
      ...row,
      id: expect.stringMatching(/^voc_[a-z][a-z0-9]{23}$/),
      source: "manual",
      observedSource: null,
    })),
  );
  expect(testDb.db.select().from(snippets).all()).toEqual(
    oldSnippets.map((row) => ({
      ...row,
      id: expect.stringMatching(/^snp_[a-z][a-z0-9]{23}$/),
    })),
  );
  const newWord = testDb.db
    .insert(vocabulary)
    .values({ word: "New word" })
    .returning()
    .get();
  const newSnippet = testDb.db
    .insert(snippets)
    .values({ trigger: "new", content: "New content" })
    .returning()
    .get();
  expect(newWord.id).toMatch(/^voc_[a-z][a-z0-9]{23}$/);
  expect(newSnippet.id).toMatch(/^snp_[a-z][a-z0-9]{23}$/);
  const rows = testDb.db.select().from(notes).all();
  const note = rows.find((row) => row.title === "Existing")!;
  expect(rows).toHaveLength(2);
  for (const row of rows) expect(row.id).toMatch(NOTE_ID);
  expect(new Set(rows.map((row) => row.id)).size).toBe(2);
  expect(note).toMatchObject({
    content: "stale SQL body",
    icon: "🌻",
    createdAt: new Date(1000000),
    updatedAt: new Date(2000000),
    userId: null,
    contentFormat: "legacy",
  });
  expect(note).not.toHaveProperty("syncId");
  const recovery = testDb.db.select().from(yjsUpdates).get()!;
  expect(recovery).toMatchObject({
    id: 7,
    noteId: note.id,
    updateData: update,
    createdAt: new Date(1234000),
  });
  expect(testDb.db.$client.prepare("PRAGMA foreign_key_check").all()).toEqual(
    [],
  );
  expect(markdownOf(loadNoteBody(note.id))).toBe("Preserved body\n");
  expect(testDb.db.select().from(yjsUpdates).get()).toEqual(recovery);
  const converted = testDb.db.select().from(notes).all();
  migrateDatabase(testDb.db, { migrationsFolder: migrations });
  expect(testDb.db.select().from(notes).all()).toEqual(converted);
  expect(
    testDb.db.$client
      .prepare(
        "SELECT name FROM sqlite_master WHERE name LIKE '__note%' OR name LIKE '__saved_yjs%'",
      )
      .all(),
  ).toEqual([]);
  testDb.db.$client.prepare("DELETE FROM notes WHERE id = ?").run(note.id);
  expect(testDb.db.select().from(yjsUpdates).all()).toEqual([]);
});

it("rolls back ID remapping and recovery rows if a later pending migration fails", () => {
  copyMigrations(13);
  writeFileSync(
    join(folder, "0013_notes_markdown.sql"),
    readFileSync(join(folder, "0013_notes_markdown.sql"), "utf8") +
      "\n--> statement-breakpoint\nSELECT * FROM missing_migration_table;",
  );
  expect(() =>
    migrateDatabase(testDb.db, { migrationsFolder: folder }),
  ).toThrow();
  expect(
    testDb.db.$client
      .prepare("SELECT id, content FROM notes ORDER BY id")
      .all(),
  ).toEqual([
    { id: 42, content: "stale SQL body" },
    { id: 43, content: "" },
  ]);
  expect(
    testDb.db.$client
      .prepare("SELECT id, note_id, update_data FROM yjs_updates")
      .get(),
  ).toEqual({ id: 7, note_id: 42, update_data: update });
  expect(
    testDb.db.$client
      .prepare("SELECT count(*) AS count FROM __drizzle_migrations")
      .get(),
  ).toEqual({ count: 11 });
  migrateDatabase(testDb.db, { migrationsFolder: migrations });
  expect(
    testDb.db
      .select()
      .from(notes)
      .all()
      .every((note) => NOTE_ID.test(note.id)),
  ).toBe(true);
});

it("removes the old device-only choice while preserving notes, recovery data, and pending sync", () => {
  copyMigrations(16);
  migrateDatabase(testDb.db, { migrationsFolder: folder });
  const database = testDb.db;
  const client = database.$client;
  client
    .prepare(
      `INSERT INTO notes (id, title, content, content_format, account_id, sync_error)
       VALUES (?, 'Owned', ?, 'markdown-v1', 'alice', 'pending retry')`,
    )
    .run(createEntityId("note"), "# Pending edit\n");
  const noteTitled = (title: string) =>
    database
      .select(legacyNoteColumns)
      .from(notes)
      .all()
      .find((note) => note.title === title)!;
  const kept = noteTitled("Existing");
  const owned = noteTitled("Owned");
  client
    .prepare(
      "UPDATE notes SET local_only = 1, legacy_content = ?, migration_error = ? WHERE id = ?",
    )
    .run("original backup", "conversion needs recovery", kept.id);
  const identity = {
    scopeType: "user" as const,
    scopeId: "alice",
    collection: "note" as const,
  };
  const payload = noteSyncPayload(owned);
  database
    .insert(syncOutbox)
    .values([
      {
        ...identity,
        syncId: owned.id,
        desiredPayload: payload,
        desiredSequence: 7,
        desiredBaseSyncVersion: 4,
        desiredNotBefore: 123456,
      },
      {
        ...identity,
        syncId: "deleted-note",
        desiredPayload: null,
        desiredSequence: 8,
        desiredBaseSyncVersion: 5,
      },
    ])
    .run();
  database
    .insert(syncItemState)
    .values({
      ...identity,
      syncId: owned.id,
      acceptedSyncVersion: 4,
      noteRemoteVersion: 3,
      acceptedPayload: payload,
    })
    .run();
  database
    .insert(syncCollectionState)
    .values({ ...identity, cursor: 9 })
    .run();
  const before = {
    notes: database.select(legacyNoteColumns).from(notes).all(),
    recovery: database.select().from(yjsUpdates).all(),
    outbox: database.select().from(syncOutbox).all(),
    state: database.select().from(syncItemState).all(),
    cursors: database.select().from(syncCollectionState).all(),
  };

  migrateDatabase(database, { migrationsFolder: migrations });
  migrateDatabase(database, { migrationsFolder: migrations });

  expect(client.prepare("PRAGMA table_info(notes)").all()).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ name: "local_only" })]),
  );
  expect(database.select().from(notes).all()).toEqual(before.notes);
  expect(database.select().from(yjsUpdates).all()).toEqual(before.recovery);
  expect(database.select().from(syncOutbox).all()).toEqual(before.outbox);
  expect(database.select().from(syncItemState).all()).toEqual(before.state);
  expect(database.select().from(syncCollectionState).all()).toEqual(
    before.cursors,
  );
  expect(client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  client.prepare("DELETE FROM notes WHERE id = ?").run(kept.id);
  expect(database.select().from(yjsUpdates).all()).toEqual(
    before.recovery.filter((row) => row.noteId !== kept.id),
  );
});

it("keeps all rows and their owners when the owner column becomes user_id", () => {
  copyMigrations(26);
  migrateDatabase(testDb.db, { migrationsFolder: folder });
  const client = testDb.db.$client;
  client.exec(`
    UPDATE notes SET account_id = 'alice' WHERE title = 'Existing';
    INSERT INTO activity_materialization_state (id, account_id) VALUES (1, 'alice');
    INSERT INTO note_recordings
      (id, note_id, account_id, processing, started_at_ms, tracks, audio_state)
      VALUES ('rec_1', 'nt_1', 'alice', 'cloud', 1, '["mic"]', 'uploaded'),
             ('rec_2', 'nt_1', NULL, 'local', 2, '["mic"]', 'on_device');
    INSERT INTO note_generations
      (id, note_id, view_id, account_id, producer, trigger, language, inputs, state, created_at_ms)
      VALUES ('gen_1', 'nt_1', 'nt_1.summary', 'alice', 'cloud', 'auto', 'auto', '{"transcripts":[]}', 'done', 1);
    INSERT INTO note_views
      (id, note_id, account_id, language, content, created_at, revision, doc_id, doc_format, doc_state)
      VALUES ('nt_1.summary', 'nt_1', 'alice', 'auto', 'Summary', 1, 1, 'doc_1', 1, x'00');
    INSERT INTO ask_chats (id, account_id, title, created_at_ms, last_question_at_ms)
      VALUES ('chat_1', 'alice', 'Question', 1, 1), ('chat_2', NULL, 'Signed out', 2, 2);
  `);
  const tables = [
    "notes",
    "activity_materialization_state",
    "note_recordings",
    "note_generations",
    "note_views",
    "ask_chats",
  ];
  const rowsOf = (table: string) =>
    client.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<
      string,
      unknown
    >[];
  const before = tables.map(rowsOf);

  migrateDatabase(testDb.db, { migrationsFolder: migrations });

  expect(tables.map(rowsOf)).toEqual(
    before.map((rows) =>
      rows.map(({ account_id, ...row }) => ({ ...row, user_id: account_id })),
    ),
  );
  expect(client.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});
