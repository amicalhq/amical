import type { SYNC_COLLECTION_DEFINITIONS } from "@amical/api-contracts/apps/v1";
import type { SyncCollection } from "../schema";
import { snippetAdapter, vocabularyAdapter } from "./vocabulary-and-snippets";
import { noteDocAdapter } from "./note-docs";
import { noteAdapter } from "./notes";
import { noteViewAdapter } from "./note-views";
import type { SyncCollectionAdapter } from "./types";

type AdapterOf<Collection extends SyncCollection> =
  (typeof SYNC_COLLECTION_DEFINITIONS)[Collection]["key"] extends undefined
    ? SyncCollectionAdapter<Collection>
    : SyncCollectionAdapter<Collection> &
        Required<Pick<SyncCollectionAdapter<Collection>, "keyed">>;

/** The local table of each collection. A new collection needs a line here. */
const adapters: { [Collection in SyncCollection]: AdapterOf<Collection> } = {
  vocabulary: vocabularyAdapter,
  snippet: snippetAdapter,
  note: noteAdapter,
  note_v2: noteDocAdapter,
  note_view: noteViewAdapter,
};

// The engine gives each adapter only payloads of its own collection.
export const SYNC_ADAPTERS = adapters as Record<
  SyncCollection,
  SyncCollectionAdapter
>;
