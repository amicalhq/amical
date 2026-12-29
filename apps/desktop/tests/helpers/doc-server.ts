import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  NOTE_DOC_FORMAT,
  createNoteDoc,
  mergeNoteDocs,
  noteDocToMarkdown,
  updateNoteDoc,
  type NoteMeta,
} from "@amical/note-doc";
import {
  SYNC_COLLECTION_DEFINITIONS,
  SYNC_LIMITS,
  SyncPushRequestSchema,
  syncCollectionLimits,
  type NotePayload,
  type NoteV2Payload,
  type SyncPushMutation,
} from "@amical/api-contracts/apps/v1";
import { Effect } from "effect";
import { vi } from "vite-plus/test";
import { updateSettingsSection } from "@/db/app-settings";
import { beginUserSyncSession } from "@/db/sync";
import { contextIsActive } from "@/db/settings-sync/active-state";
import type { AuthService } from "@/services/auth-service";
import { SettingsSyncClient } from "@/services/settings-sync-client";
import {
  SettingsSyncRunner,
  type NotifyRenderers,
} from "@/services/settings-sync-runner";
import type { NoteDocState } from "@/notes/types";
import { addText } from "./note-docs";

type StoredDoc = NoteDocState & { format: number };
interface StoredNote {
  syncVersion: number;
  /** Null if the note is deleted. */
  payload: NotePayload | null;
  /** Null until an app needs it. */
  doc: StoredDoc | null;
}
type Push = Pick<SyncPushMutation, "syncId" | "expectedSyncVersion">;

const base64 = (state: Uint8Array) => Buffer.from(state).toString("base64");

/** The notes of one account in the cloud, by the rules of the sync contract. */
export class DocServer {
  /** Whether the server lists `note_v2` and `note_view`. It never has a view. */
  hasDocs = true;
  maxPayloadBytes = SYNC_COLLECTION_DEFINITIONS.note_v2.maxItemBytes!;
  readonly notes = new Map<string, StoredNote>();
  /** The number of changes that the server got, for each collection. */
  readonly pushes = { note: 0, note_v2: 0 };
  /** Runs when the server has a push, before the app gets the reply. */
  beforeReply: () => void | Promise<void> = () => {};
  private version = 0;

  constructor(readonly accountId: string) {}

  textOf(syncId: string): string | undefined {
    return this.notes.get(syncId)?.payload?.body.content;
  }

  delete(syncId: string): StoredNote {
    return this.store(syncId, null, null);
  }

  /** Another device adds a paragraph to the document of a note. */
  addText(syncId: string, text: string): void {
    const doc = this.docOf(syncId);
    this.pushDoc(syncId, { ...doc, state: addText(doc, text).state });
  }

  /** Another device changes the title or the icon. */
  setMeta(syncId: string, meta: Partial<NoteMeta>): void {
    const doc = this.docOf(syncId);
    const state = updateNoteDoc(doc.state, null, meta);
    this.pushDoc(syncId, { ...doc, state });
  }

  /** An app that has only Markdown saves a text. */
  pushText(syncId: string, content: string): void {
    const { payload, syncVersion } = this.notes.get(syncId)!;
    this.pushMarkdown(
      { syncId, expectedSyncVersion: syncVersion },
      { ...payload!, body: { format: "markdown", content } },
    );
  }

  /** The server makes the document of a Markdown note, with the same version. */
  docOf(syncId: string): StoredDoc {
    const note = this.notes.get(syncId)!;
    const { title, icon, body } = note.payload!;
    note.doc ??= {
      docId: randomUUID(),
      format: NOTE_DOC_FORMAT,
      state: createNoteDoc(body.content, { title, icon }),
    };
    return note.doc;
  }

  private store(
    syncId: string,
    payload: NotePayload | null,
    doc: StoredDoc | null,
  ): StoredNote {
    const note = { syncVersion: ++this.version, payload, doc };
    this.notes.set(syncId, note);
    return note;
  }

  private pushDelete(syncId: string) {
    const stored = this.notes.get(syncId);
    const applied = !stored || stored.payload !== null;
    const { syncVersion } = applied ? this.delete(syncId) : stored;
    return { status: "ok", syncId, syncVersion, applied };
  }

  private pushMarkdown(
    { syncId, expectedSyncVersion }: Push,
    payload: NotePayload | null,
  ) {
    const stored = this.notes.get(syncId);
    const old = stored?.payload ?? null;
    if (stored && isDeepStrictEqual(old, payload)) {
      const { syncVersion } = stored;
      return { status: "ok", syncId, syncVersion, applied: false };
    }
    if (expectedSyncVersion !== (stored?.syncVersion ?? null))
      return {
        status: "conflict",
        reason: "version_conflict",
        syncId,
        canonical: stored ? this.itemOf("note", syncId) : null,
      };
    if (!payload) return this.pushDelete(syncId);
    const { title, icon, body } = payload;
    const markdown = body.content === old?.body.content ? null : body.content;
    const doc = stored?.doc && {
      ...stored.doc,
      state: updateNoteDoc(stored.doc.state, markdown, { title, icon }),
    };
    const { syncVersion } = this.store(syncId, payload, doc ?? null);
    return { status: "ok", syncId, syncVersion, applied: true };
  }

  private pushDoc(syncId: string, sent: StoredDoc, createdAtMs = 0) {
    const stored = this.notes.get(syncId);
    if (stored && !stored.payload)
      return {
        status: "conflict",
        reason: "version_conflict",
        syncId,
        canonical: this.itemOf("note_v2", syncId),
      };
    if (stored && this.docOf(syncId).docId !== sent.docId) {
      const { syncVersion } = stored;
      const canonical = this.itemOf("note_v2", syncId);
      return { status: "ok", syncId, syncVersion, applied: false, canonical };
    }
    const { state, markdown, isChanged, isIncomingBehind, title, icon } =
      mergeNoteDocs(stored?.doc?.state ?? null, sent.state);
    const { syncVersion } = isChanged
      ? this.store(
          syncId,
          {
            schemaVersion: 1,
            title,
            icon,
            body: {
              format: "markdown",
              content: markdown ?? stored!.payload!.body.content,
            },
            createdAtMs: stored?.payload?.createdAtMs ?? createdAtMs,
            updatedAtMs: Date.now(),
          },
          {
            docId: sent.docId,
            format: Math.max(sent.format, stored?.doc?.format ?? 0),
            state,
          },
        )
      : stored!;
    return {
      status: "ok",
      syncId,
      syncVersion,
      applied: isChanged,
      ...(isIncomingBehind && { canonical: this.itemOf("note_v2", syncId) }),
    };
  }

  private itemOf(collection: "note" | "note_v2", syncId: string) {
    const { syncVersion, payload } = this.notes.get(syncId)!;
    if (!payload || collection === "note")
      return { collection, syncId, syncVersion, payload };
    const { docId, format, state } = this.docOf(syncId);
    const doc = { docId, format, state: base64(state) };
    return { collection, syncId, syncVersion, payload: { ...payload, doc } };
  }

  private bootstrap() {
    return {
      scopes: [
        {
          scopeType: "user",
          scopeId: this.accountId,
          role: null,
          canWrite: true,
          latestSyncVersion: this.version,
        },
      ],
      capabilities: {
        collections: [
          "note",
          ...(this.hasDocs ? ["note_v2", "note_view"] : []),
        ],
        ...SYNC_LIMITS,
        oneScopePerPush: true,
        ...(this.hasDocs && {
          note_v2: {
            format: NOTE_DOC_FORMAT,
            maxPayloadBytes: this.maxPayloadBytes,
            ...syncCollectionLimits("note_v2"),
            // Small, so that a few notes need more than one page.
            maxPullLimit: 3,
          },
        }),
      },
    };
  }

  private pull({ searchParams }: URL) {
    const requests = JSON.parse(searchParams.get("collections")!) as {
      collection: "note" | "note_v2" | "note_view";
      cursor: number;
      limit: number;
    }[];
    return {
      scopeType: searchParams.get("scopeType"),
      scopeId: searchParams.get("scopeId"),
      collections: requests.map(({ collection, cursor, limit }) => {
        if (collection === "note_view")
          return { collection, items: [], cursor, hasMore: false };
        const newer = [...this.notes]
          .filter(([, { syncVersion }]) => syncVersion > cursor)
          .sort(([, a], [, b]) => a.syncVersion - b.syncVersion);
        const page = newer
          .slice(0, limit)
          .map(([syncId]) => this.itemOf(collection, syncId));
        return {
          collection,
          items: page,
          cursor: page.at(-1)?.syncVersion ?? cursor,
          hasMore: newer.length > page.length,
        };
      }),
    };
  }

  private push(body: unknown) {
    const { mutations } = SyncPushRequestSchema.parse(body);
    return {
      results: mutations.map((mutation) => {
        if (mutation.collection === "note") {
          this.pushes.note++;
          return this.pushMarkdown(mutation, mutation.payload);
        }
        if (mutation.collection !== "note_v2") throw new Error("Not a note");
        this.pushes.note_v2++;
        const payload: NoteV2Payload | null = mutation.payload;
        if (!payload) return this.pushDelete(mutation.syncId);
        const state = new Uint8Array(Buffer.from(payload.doc.state, "base64"));
        const doc = { ...payload.doc, state };
        return this.pushDoc(mutation.syncId, doc, payload.createdAtMs);
      }),
    };
  }

  readonly fetch = async (
    url: URL,
    init: RequestInit = {},
  ): Promise<Response> => {
    const isPush = url.pathname.endsWith("/push");
    const reply = isPush
      ? this.push(JSON.parse(String(init.body)))
      : url.pathname.endsWith("/pull")
        ? this.pull(url)
        : this.bootstrap();
    const response = new Response(JSON.stringify(reply));
    if (isPush) await this.beforeReply();
    return response;
  };

  /** The text of the document. It must be the same as the Markdown. */
  docText(syncId: string): string {
    return noteDocToMarkdown(this.docOf(syncId).state);
  }
}

const auth = {
  getIdToken: () => Effect.succeed("token"),
} as unknown as AuthService;

/** One full sync of this device, with the real client of the app. */
export async function syncNotes(
  { accountId, fetch }: Pick<DocServer, "accountId" | "fetch">,
  notifyRenderers: NotifyRenderers = () => {},
): Promise<void> {
  vi.stubGlobal("fetch", fetch);
  const runner = new SettingsSyncRunner(
    new SettingsSyncClient(auth),
    (effect) => effect,
    notifyRenderers,
  );
  const scope = { accountId, scopeType: "user", scopeId: accountId } as const;
  await updateSettingsSection("auth", {
    isAuthenticated: true,
    idToken: null,
    accessToken: null,
    refreshToken: null,
    expiresAt: null,
    userInfo: { sub: accountId },
  });
  // The app starts a session one time, not at each sync.
  const context = contextIsActive(scope)
    ? scope
    : await beginUserSyncSession(accountId);
  await Effect.runPromise(runner.run(context));
}
