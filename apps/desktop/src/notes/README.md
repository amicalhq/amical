# Desktop note bodies

`notes.content` always has the text of a note as UTF-8 Markdown when
`content_format` is `markdown-v1`. The list and the search read it. `updated_at`
changes for body, title, or icon edits.

The editor (TipTap) works on a Yjs document, so that edits from two windows merge.
There are two kinds of notes:

- A note that syncs as a document has it in the table `note_doc`. The document
  also has the title and the icon. `notes` has a copy of the text, the title and
  the icon, and each edit writes both.
- Any other note is only Markdown: one without an account, or one that the server
  did not make a document of yet. The main process makes a document from the
  Markdown and has it only in memory (`markdown-docs.ts`). A save writes Markdown.

`packages/note-doc` converts between Markdown and documents. The cloud service
uses the same code, so both make the same text from the same document.

## Titles and empty notes

`notes.title` holds only a title that the user gave. It is `""` until then, and
the app shows the start of the first line of text instead (`title.ts`). Clear the
title to get the automatic one back. The automatic title is not stored, so it
needs no sync and cannot go out of date. Only a conflict copy stores it, as the
start of its own title.

The AI title that comes with a summary is stored, but only while `notes.title` is
`""`. It then takes the place of the automatic title, and syncs as an edit.

A new note is a draft in the memory of `NotesService`. The first text, title or
icon saves it, with the id that the page already has. So a note that the user
leaves empty is never in the database, the list, the search or the sync queue.
A recording also saves it, when the capture starts.

Once saved, a note stays until the user deletes it, also if they remove
everything from it.

## Markdown profile v1

CommonMark blocks and inline syntax: paragraphs, headings 1–6, bold, italic,
ordered/unordered lists with nesting, links (including titles), block quotes,
inline code, fenced code (with optional language), and thematic/horizontal rules.
The explicit GFM extensions are double-tilde strikethrough, task lists, and
literal URL/email autolinks. Tables, images, footnotes and raw HTML rendering are
not part of the profile. Raw HTML is displayed as text. Only `http:`, `https:`
and `mailto:` links can be active; control characters and whitespace in link
URLs are rejected. Pasted unsafe links become plain text.

Soft line breaks are rendered as editor line breaks; edits serialize them as
CommonMark hard breaks. Blank editor paragraphs are Markdown block separators,
not distinct empty blocks. Repeated blank separators may render as one gap.
Opening a note does not change it, so original Markdown spelling, whitespace,
line endings and timestamps stay unchanged until an actual edit. Inline/code
contents and literal Markdown punctuation are escaped by the serializer. Code
fences expand when needed to contain backticks. There is no local body-size cap.

Migration drops underline, highlight, subscript/superscript, case-conversion
styles, custom CSS, block alignment/indentation, and explicit text direction.
It preserves the underlying text, supported inline formatting, and nested list
structure. Unsafe links become their text labels; code-block styling is removed.
The original styling remains in the retained migration backup. All converted
notes use the same editable Markdown path; there is no legacy rendering mode.
Unknown content-bearing nodes, malformed data, and structures that fail the
semantic round-trip check still require recovery rather than discarding content.
The editor drops unsupported formatting of pasted text. Unreadable legacy data
shows a conversion error; its originals stay in the database. Conversion does not
preserve every Lexical style.

## Migration and recovery

The existing data-migration runner visits each legacy note in its own SQLite
transaction. It applies every Yjs update in ascending row-ID order, checks for
unresolved update dependencies, and converts the reconstructed `Y.Text` content.
The old SQL content column is a fallback only when no Yjs rows exist and it
contains a recognizable Lexical document. An empty column without updates is
an empty note. A populated stale column never overrides Yjs. Pre-Lexical plain
Y.Text is recognized only when the old `notesLexical` migration marker is absent;
JSON-looking malformed content remains protected.

A successful transaction stores Markdown, the format marker, and the old SQL
column in `legacy_content`. The preceding ID migration changes each integer note ID to a prefixed CUID2 and remaps
its Yjs foreign keys. The Markdown conversion preserves that ID, title, icon,
creation/edit times, and references. The Yjs rows stay byte-for-byte intact. Failed conversions
store `content_format = 'blocked'` and `migration_error`, leaving the original
body and blobs intact. A crash rolls back the whole note transaction. Reruns
skip converted rows and retry failed rows, including notes blocked by an earlier
formatting policy.
Opening also checks the per-note marker, so it cannot overwrite an edited body.

Recovery data stays until the note is deleted or the user logs out. Work on a database copy: inspect
`legacy_content`, `migration_error`, and all `yjs_updates` rows for the note,
ordered by `id`. After fixing the source or adding a tested converter, rerun
the migration on the copy.
Never reset a successfully migrated note: its Markdown may contain newer edits.
Deleting a note still explicitly deletes its recovery rows through the existing
foreign-key cascade. Malformed blobs that cannot be reconstructed require
recovery from the retained database rows; the UI cannot invent their content.

TODO: Once legacy migration recovery is no longer needed, add a cleanup migration
to remove retained backups and obsolete schema fields/tables, then remove the legacy conversion code.

## Editor and saves

The main notes page and the notes widget use the same `NoteEditor`. A
`NoteDocProvider` connects its document to the main process:

- It sends the full document 250 ms after the last edit, and when the editor
  closes. The IPC is synchronous, so the text is in SQLite before a window closes.
  A crash can lose what was typed after the last pause of 250 ms.
- The main process merges what it gets into the document that it has. Then it
  tells all windows, and they merge the result into their editors.
- While a person types a composed character, for example in Japanese, the editor
  waits with merges.

Each document has an id. Two documents with different ids are never merged,
because the same text would be there two times. When a note gets another document,
an editor that still has the old one saves its last edits and opens the new one:

- The note was Markdown and got its document: the edits go into the document as
  Markdown. If the document has other text than the note had, they are dropped.
- The note is still Markdown, and a download changed it: if the text is different,
  the text of the download becomes a conflict copy.
- The server replaced the document of the note: the edits are dropped.

No save makes a deleted note again. For a Markdown note, an editor with unsaved
text after a delete from another device keeps the text in a new note.

## Cloud sync

Notes and their summaries use collections of the authenticated sync service. The
rules for all collections, and for all documents, are in
[`src/db/settings-sync/README.md`](../db/settings-sync/README.md).

### Documents (`note_v2`)

The app sends the full document of a note, and the server merges it with the edits
of other devices. So there are no conflict copies.

- When the server lists `note_v2`, a new note of an account is a document from the
  start. The server makes the document of a note that it has as Markdown, and a
  download brings it. The app never makes a document from an old note, because two
  devices would make two different ones.
- This goes one way, for each note. A note with a document never syncs as `note`
  again, also if the server does not list `note_v2` any more. Its changes wait then.
- While the server lists `note_v2`, the app does not download `note`: a `note_v2`
  item also has the Markdown.
- A Markdown note with a waiting edit does not take a document. The edit goes to
  the server first, as `note`. The next change of the note brings the document.
- A delete always wins, also over an edit that another device did not send yet.
- If the document has a `format` that is newer than this version of the app, the
  note shows its Markdown and is read-only.

### Markdown (`note`)

This is for notes without a document. The ids, accounts, logout and save delays
below are the same for all notes.

Bootstrap must advertise `note`; older servers continue to sync vocabulary and
snippets. Organization requests never include notes. Bodies use `markdown-v1`
and map to the version-1 Markdown payload defined by `NotePayloadSchema` in
[`packages/api-contracts/src/apps/v1/sync.ts`](../../../../packages/api-contracts/src/apps/v1/sync.ts).
Legacy bodies and recovery blobs are never uploaded.

The pending schema migrations run in order: `0011_notes_ids`,
`0012_settings_ids`, `0013_notes_markdown`, then `0014_notes_sync`.
`0017_notes_auto_adoption` removes the obsolete local-only flag. Note primary keys and Yjs note
foreign keys are strings (`nt_` plus a complete 24-character CUID2). The note's `id` is also the cloud `syncId`; there
is no separate sync-ID column or permanent integer-ID mapping. Notes created while signed in belong to that account. Existing
unowned notes automatically join the signed-in account. Notes stay local while signed out. Uploads require connectivity
and a server that advertises the `note` collection.
Logout checks persisted data for pending uploads. When changes remain, it
immediately shows sync progress and attempts to upload them without the 750 ms
delay. The whole attempt has a 15-second limit. Editors keep their normal
autosave behavior; logout does not check or force-save unsaved body/title drafts.
Successful sync automatically logs out; failed or timed-out sync offers Cancel
or Discard changes and log out. Cancelling keeps the account open even if the
background upload later finishes. With no pending changes, logout proceeds
directly. Logout clears local notes, recovery data, sync metadata, vocabulary,
snippets, dictation history, and counters, then restarts the app. Cloud copies,
device settings, and downloaded models stay intact. Restart resets in-memory
state; unsaved editor drafts, unfinished recording, and other work may be dropped.
Expired credentials preserve the data and its owner for reauthentication; a
different account requires explicit logout first. Work created after logout is
local until the next sign-in.

Create, body/title/icon edits, and deletion update the note and durable outbox in
one transaction. Pushes use accepted server versions; wall-clock timestamps do
not resolve conflicts. The remote version that title and icon saves carry advances
only on remote changes, not on local saves or their push acknowledgments. Title autosaves wait for the previous local
save to finish and carry its updated base into the next draft.

Local body and title saves both use a 250 ms debounce.

Pull application and cursor advancement are atomic.
Divergent pending edits become separate “(conflict copy)” notes before canonical
state replaces or deletes the original. A replay cannot duplicate a committed
conflict copy. A pending editor body can also be recovered after remote deletion,
using a new note ID; the deleted identity is not restored. Local deletion still
rejects delayed saves.

The client checks the 128 KiB UTF-8 JSON payload limit, 1,024-code-unit title,
64-code-unit icon, and Unicode rules. Smaller advertised payload/request limits
also apply. Invalid or oversized drafts remain intact on the device with a sync
error and do not block other items. Editing retries them. Note-containing batches
contain at most three mutations (or a smaller advertised cap); note pages request
at most 20 items. Sync updates refresh the main notes page and widget.

Local timestamps retain the existing SQLite second precision and are explicitly
converted to milliseconds in the wire payload. Network retries use the frozen
outbox payload, including its timestamps.

### Summaries of notes (`note_view`)

The collection `note_view` has the AI views of a note, the summary in v1. A view
is a row of `note_views`, and its id is `<note id>.<skill id>`. Its text is always
a document, also without an account. The server saves a summary that it made. The
device saves one that it made, an edit and a delete.

- An edit merges, as in a note. There are no conflict copies.
- A new text is a new document, which replaces the old one. An edit of the old
  document that comes later is dropped.
- An automatic result never replaces a text that the user changed or deleted.
- A delete always wins, also over an edit that another device did not send yet.
  After it, only the user can ask for a new summary.
- A view goes with its note, also with an edit that was not uploaded. So do the
  recordings and transcripts, also those that exist only on this device.

## Verification

Run the repository scripts:

```sh
pnpm --filter @amical/desktop test tests/notes
pnpm --filter @amical/desktop type:check
SKIP_CODESIGNING=true SKIP_NOTARIZATION=true AMICAL_E2E_PACKAGE=1 pnpm --filter @amical/desktop package
```

The tests use disposable SQLite databases and the real editor.
