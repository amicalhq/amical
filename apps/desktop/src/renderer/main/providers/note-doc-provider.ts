import * as Y from "yjs";
import type { ElectronAPI } from "@/types/electron-api";
import type { NoteBody } from "@/notes/types";
import { debounce } from "@/renderer/main/utils/debounce";

export type ReadyNoteBody = Extract<NoteBody, { status: "ready" }>;
export type NoteSaveIssue = "deleted" | "error" | "recovered" | null;

const SAVE_DELAY_MS = 250;
/** The editor reads the last characters shortly after a composition ends. */
const COMPOSITION_END_DELAY_MS = 50;
/** Marks a change that comes from the main process, so it is not saved again. */
const LOADED = Symbol("loaded");

/**
 * Connects the document of an open editor to the main process, which owns the
 * documents of all notes. It sends the edits of this window, and merges the
 * edits of other windows and devices into the editor.
 */
export class NoteDocProvider {
  readonly noteId: string;
  doc!: Y.Doc;
  private body!: ReadyNoteBody;
  private isPending = false;
  private readonly save = debounce(() => this.flush(), SAVE_DELAY_MS);
  private readonly unsubscribe: () => void;
  private issue: NoteSaveIssue = null;
  private isComposing = false;
  private readonly finishComposition = debounce(() => {
    this.isComposing = false;
    if (!this.isGone) this.refresh();
  }, COMPOSITION_END_DELAY_MS);
  /** The note has another document now, so the editor must open `doc` again. */
  onDoc: (() => void) | undefined;
  onStatus: ((pending: boolean, issue: NoteSaveIssue) => void) | undefined;

  constructor(
    body: ReadyNoteBody,
    private readonly api: ElectronAPI["notes"],
  ) {
    this.noteId = body.noteId;
    this.open(body);
    this.unsubscribe = api.onBodyChange((change) => {
      if (change.noteId !== undefined && change.noteId !== this.noteId) return;
      if (change.deleted) this.markDeleted();
      else if (!this.isComposing) this.refresh();
    });
  }

  listen(listeners: Pick<NoteDocProvider, "onDoc" | "onStatus">) {
    Object.assign(this, listeners);
  }

  private open(body: ReadyNoteBody) {
    this.doc?.destroy();
    this.body = body;
    this.doc = new Y.Doc();
    Y.applyUpdate(this.doc, body.state, LOADED);
    this.doc.on("update", (_update: Uint8Array, origin: unknown) => {
      if (origin !== LOADED) this.queue();
    });
  }

  /** `isForced` opens also the same document again. */
  private refresh(isForced = false) {
    try {
      let latest = this.api.loadBody(this.noteId);
      const isSame = latest.status === "ready" && this.has(latest);
      // This saves the last words of an editor whose document is gone.
      if (!isSame && this.isPending) {
        if (!this.flush()) return;
        latest = this.api.loadBody(this.noteId);
      }
      if (latest.status === "deleted") this.markDeleted();
      else if (latest.status === "ready") {
        this.issue = null;
        if (this.has(latest) && !isForced) {
          this.body = latest;
          Y.applyUpdate(this.doc, latest.state, LOADED);
        } else {
          this.open(latest);
          this.onDoc?.();
        }
        this.notify();
      }
    } catch {
      this.issue = "error";
      this.notify();
    }
  }

  private has(body: ReadyNoteBody) {
    return body.docId === this.body.docId;
  }

  /**
   * Opens the document again after a merge that the editor cannot show. The main
   * process repairs such a document when it saves it.
   */
  reopen() {
    this.isPending = true;
    if (this.flush()) this.refresh(true);
  }

  /** A merge during the input of a composed character would break the input. */
  startComposition() {
    this.finishComposition.cancel();
    this.isComposing = true;
  }

  endComposition() {
    this.finishComposition();
  }

  get isReadOnly() {
    return !!this.body.isReadOnly;
  }

  get isEditable() {
    return !this.isReadOnly && !this.isGone;
  }

  private get isGone() {
    return this.issue === "deleted" || this.issue === "recovered";
  }

  private queue() {
    if (this.isGone) return;
    this.isPending = true;
    this.issue = null;
    this.save();
    this.notify();
  }

  flush(): boolean {
    this.save.cancel();
    if (!this.isPending) return true;
    try {
      const { docId, origin } = this.body;
      const state = Y.encodeStateAsUpdate(this.doc);
      const result = this.api.saveBody(this.noteId, { docId, state }, origin);
      if (result.status === "saved") {
        this.isPending = false;
        this.issue = result.recovered ? "recovered" : null;
      } else if (result.status === "deleted") this.markDeleted();
      else this.issue = "error";
    } catch {
      this.issue = "error";
    }
    this.notify();
    return !this.isPending;
  }

  private markDeleted() {
    this.isPending = false;
    if (this.issue !== "recovered") this.issue = "deleted";
    this.save.cancel();
    this.notify();
  }

  private notify() {
    this.onStatus?.(this.isPending, this.issue);
  }

  destroy() {
    this.flush();
    this.unsubscribe();
    this.save.cancel();
    this.finishComposition.cancel();
    this.doc.destroy();
  }
}
