// Metadata for recovering an open editor draft after remote deletion.
export interface NoteSaveOrigin {
  accountId: string | null;
  title: string;
  icon: string | null;
  createdAtMs: number;
}

/** The document of an editor. The state is the full Yjs state. */
export interface NoteDocState {
  docId: string;
  state: Uint8Array;
}

export type NoteBody =
  | ({
      status: "ready";
      noteId: string;
      origin?: NoteSaveOrigin;
    } & NoteDocState)
  | {
      status: "blocked";
      noteId: string;
      reason: string;
    }
  | { status: "deleted"; noteId: string };

export type NoteSaveResult =
  | { status: "saved"; recovered?: boolean }
  | { status: "deleted" }
  | { status: "error"; message: string };

export interface NoteBodyChange {
  noteId?: string;
  deleted?: boolean;
}
