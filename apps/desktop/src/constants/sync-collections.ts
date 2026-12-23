// The collections this app implements. A new collection in the contract must
// not start to sync here until the app supports it. The database schema loads
// this file outside the app build, so it has no imports.
export const SETTINGS_SYNC_COLLECTIONS = [
  "vocabulary",
  "snippet",
  "note",
  "note_v2",
  "note_view",
] as const;

export type SyncCollection = (typeof SETTINGS_SYNC_COLLECTIONS)[number];
