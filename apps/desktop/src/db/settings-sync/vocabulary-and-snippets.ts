import { and, eq, isNull } from "drizzle-orm";
import {
  snippets,
  syncItemState,
  vocabulary,
  type Snippet,
  type SnippetSyncPayload,
  type Vocabulary,
  type VocabularySyncPayload,
} from "../schema";
import { itemWhere, otherOrganizationsWhere } from "./query";
import type {
  ReceivedPayload,
  SentPayload,
  SyncCollectionAdapter,
  SyncContext,
} from "./types";

// Personal rows have no scope id in their table.
const PERSONAL_SCOPE_ID = "";

export function vocabularySyncPayload(row: {
  word: string;
  replacementWord: string | null;
}): VocabularySyncPayload {
  return { word: row.word, replacement: row.replacementWord };
}

export function snippetSyncPayload(row: {
  trigger: string;
  content: string;
}): SnippetSyncPayload {
  return { trigger: row.trigger, content: row.content };
}

const localScope = ({
  scopeType,
  scopeId,
}: Pick<SyncContext, "scopeType" | "scopeId">) => ({
  scopeType,
  scopeId: scopeType === "user" ? PERSONAL_SCOPE_ID : scopeId,
});

// Both tables have the same shape: an id in a scope, and a name that is unique there.
function vocabularyOrSnippetAdapter<
  Collection extends "vocabulary" | "snippet",
  Row extends Vocabulary | Snippet,
>(options: {
  collection: Collection;
  table: typeof vocabulary | typeof snippets;
  keyColumn: typeof vocabulary.word | typeof snippets.trigger;
  toPayload: (row: Row) => SentPayload<Collection>;
  toColumns: (payload: ReceivedPayload<Collection>) => object;
}) {
  const { collection, toPayload, toColumns } = options;
  const keyColumn = options.keyColumn as typeof vocabulary.word;
  // The query builder cannot write to a union of tables.
  const table = options.table as typeof vocabulary;
  const inScope = (scope: Pick<SyncContext, "scopeType" | "scopeId">) => {
    const { scopeType, scopeId } = localScope(scope);
    return and(eq(table.scopeType, scopeType), eq(table.scopeId, scopeId));
  };

  return {
    write(database, fence, syncId, payload) {
      const isItem = and(inScope(fence), eq(table.id, syncId));
      if (payload === null) {
        database.delete(table).where(isItem).run();
        return;
      }
      const now = new Date();
      const values = {
        ...(toColumns(payload) as Pick<Vocabulary, "word">),
        updatedAt: now,
      };
      const updated = database
        .update(table)
        .set(values)
        .where(isItem)
        .returning({ id: table.id })
        .get();
      if (updated) return;
      database
        .insert(table)
        .values({ id: syncId, ...localScope(fence), ...values, createdAt: now })
        .run();
    },

    keyed: {
      findByKey(database, fence, key) {
        const row = database
          .select({ id: table.id })
          .from(table)
          .where(and(inScope(fence), eq(keyColumn, key)))
          .get();
        return row?.id ?? null;
      },

      listKeys(database, fence) {
        return database
          .select({ key: keyColumn })
          .from(table)
          .where(inScope(fence))
          .all()
          .map((row) => row.key);
      },
    },

    listUnsynced(database, accountId) {
      const scope = { scopeType: "user" as const, scopeId: accountId };
      return database
        .select({ row: table })
        .from(table)
        .leftJoin(
          syncItemState,
          itemWhere({ ...scope, collection, syncId: table.id }),
        )
        .where(and(inScope(scope), isNull(syncItemState.syncId)))
        .all()
        .map(({ row }) => ({
          syncId: row.id,
          payload: toPayload(row as unknown as Row),
        }));
    },

    clearOrganizations(database, keepScopeId) {
      database
        .delete(table)
        .where(otherOrganizationsWhere(table, keepScopeId))
        .run();
    },
  } satisfies SyncCollectionAdapter<Collection>;
}

export const vocabularyAdapter = vocabularyOrSnippetAdapter({
  collection: "vocabulary",
  table: vocabulary,
  keyColumn: vocabulary.word,
  toPayload: (row: Vocabulary) => vocabularySyncPayload(row),
  toColumns: ({ word, replacement }) => ({
    word,
    replacementWord: replacement,
  }),
});

export const snippetAdapter = vocabularyOrSnippetAdapter({
  collection: "snippet",
  table: snippets,
  keyColumn: snippets.trigger,
  toPayload: (row: Snippet) => snippetSyncPayload(row),
  toColumns: ({ trigger, content }) => ({ trigger, content }),
});
