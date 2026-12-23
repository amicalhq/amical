# Sync engine

Syncs vocabulary, snippets and notes between the devices of an account. The engine
is the same for all collections. Rules that are only for notes are in
[`src/notes/README.md`](../../notes/README.md#cloud-sync).

## Where the rules are

- `SYNC_COLLECTION_DEFINITIONS` in the sync contract
  ([`packages/api-contracts/src/apps/v1/sync.ts`](../../../../../packages/api-contracts/src/apps/v1/sync.ts))
  has the limits, scopes, unique names and id forms of each collection.
- `adapters.ts` has one adapter per collection, for its local table: write an
  item, list rows that were never queued, and optional steps for a lost or a
  refused change.
- `src/constants/sync-collections.ts` lists the collections that this app
  implements.

## Order of uploads and downloads

- Uploads wait 750 ms after the last saved edit. Pending changes from an earlier
  run upload at the first sync after the start.
- An already-captured head can finish while later edits wait. Uncaptured edits
  coalesce into the latest payload.
- Rows from before the sign-in enter the sync queue only after the first download,
  so that an item of the account wins over an old local item with the same name.
  An edit after the sign-in enters the queue at once.

## Unique names

Only vocabulary (the word) and snippets (the trigger) have unique names. Two notes
can have the same title.

- If two items have the same name, the latest upload wins and the server deletes
  the other item. So a change that gives up a name uploads before the change that
  takes it, and both sides of a swap are in one push.
- A waiting change keeps its name when a pull brings another item with that name.
  The other item has no local row until the change uploads, or loses.

## Documents

The items of `note_v2` and `note_view` are Yjs documents. An adapter with `docIdOf` tells the engine
so. The comment of `SentDocSchema` in the sync contract has the rules for the app.

- The local row has the state that the server accepted, with later edits. So
  `accepted_payload` stays null.
- A new text of a view is a new document. The reply to an edit of the old document
  does not replace it.
- A download does not replace a document with a waiting edit. The app also keeps the
  old accepted version then, so that it does not skip that content later.

## Ids

New note, vocabulary, and snippet IDs use `nt_`, `voc_`, and `snp_` prefixes plus
the full 24-character CUID2 output. Migration `0012_settings_ids` rekeys existing
live vocabulary/snippet UUIDs once after clearing their outbox, saved server
state, and pull cursors, including pending deletions. Normal sync enrolls the
remaining rows again. Content, timestamps, and scope are preserved locally; the
first download may restore the UUID and content of the account. The migration
journal prevents repeatedly rekeying those returned UUIDs. Notes are unaffected by
this settings migration. Both ID formats remain valid. Upgrade the cloud ID
contract before releasing clients that create prefixed IDs. All receiving clients
must accept both formats.

## Add a collection

1. Copy its definition into the sync contract.
2. Add its adapter to `adapters.ts` and its name to
   `src/constants/sync-collections.ts`.
3. Add its table and UI. `clearUserData` must also delete the table at logout.

The push and pull code does not change. A collection can replace an older one, as
`note_v2` does with `note`: its adapter names the old one in `replaces`.
