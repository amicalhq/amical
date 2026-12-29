import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import * as Y from "yjs";
import { notes, syncOutbox } from "@/db/schema";
import { findNoteDoc } from "@/db/settings-sync/note-docs";
import type { NoteDocProvider } from "@/renderer/main/providers/note-doc-provider";
import type { NoteBodyChange } from "@/notes/types";
import { DocServer } from "../helpers/doc-server";
import { paragraphOf } from "../helpers/note-docs";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { setTestDatabase } from "../setup";

/**
 * Random use of the same notes on several devices. Each word is typed one time,
 * so a lost word and a text that is there two times are easy to find.
 *
 * NOTE_DOC_RUNS=2000 NOTE_DOC_SEED=1 pnpm vitest run tests/notes/note-docs-random
 */
const RUNS = Number(process.env.NOTE_DOC_RUNS ?? 15);
const FIRST_SEED = Number(process.env.NOTE_DOC_SEED ?? 1);
const DEVICES = 3;
const STEPS = 60;

function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (part: number) => next() < part,
    below: (count: number) => Math.floor(next() * count),
    pick: <T>(values: readonly T[]): T | undefined =>
      values[Math.floor(next() * values.length)],
  };
}

const wordsOf = (text: string | null | undefined): string[] =>
  text?.match(/w\d+x/g) ?? [];

/** The code of one app, with its own memory. */
async function loadApp() {
  vi.resetModules();
  const [db, body, sync, provider, helper] = await Promise.all([
    import("@/db/notes"),
    import("@/db/note-body"),
    import("@/db/sync"),
    import("@/renderer/main/providers/note-doc-provider"),
    import("../helpers/doc-server"),
  ]);
  return { db, body, sync, provider, helper };
}
type App = Awaited<ReturnType<typeof loadApp>>;
/** Loading is slow. The ids of notes are new in each world, so a world can use
 * the apps of an earlier one. */
const apps: App[] = [];

class World {
  readonly server = new DocServer("alice");
  readonly devices: Device[] = [];
  /** Each word, with the note that it was typed in. */
  readonly typed = new Map<string, string>();
  /** Words in a line that a user removed, or in a note that a user deleted. */
  readonly removed = new Set<string>();
  readonly log: string[] = [];
  /**
   * Some notes are Markdown, and an app without documents edits them too. Then
   * users only add lines: the server compares lines to put Markdown in a
   * document, so text in a line that two devices change can be lost.
   */
  readonly hasMarkdown: boolean;
  /** If not, users type in lines. Text in a line that is removed is gone. */
  readonly removesLines: boolean;
  private startedApps = 0;

  constructor(readonly random: ReturnType<typeof randomFrom>) {
    this.hasMarkdown = random.chance(0.5);
    this.removesLines = random.chance(0.5);
    this.server.hasDocs = !this.hasMarkdown || random.chance(0.4);
  }

  remove(text: string | undefined) {
    for (const word of wordsOf(text)) this.removed.add(word);
  }

  /** An app that has nothing of this world in its memory. */
  async startApp(): Promise<App> {
    const app = (apps[this.startedApps++] ??= await loadApp());
    app.sync.pauseSyncSession();
    return app;
  }

  word(noteId: string): string {
    const word = `w${this.typed.size + 1}x`;
    this.typed.set(word, noteId);
    return word;
  }

  /**
   * The words that nobody removed, but that are not on the server. A note that
   * is still Markdown can have a conflict copy with the word.
   */
  lostWords(): string[] {
    const { server, removed } = this;
    const stored = new Set(
      [...server.notes.keys()].flatMap((id) => wordsOf(server.textOf(id))),
    );
    return [...this.typed].flatMap(([word, noteId]) =>
      stored.has(word) || removed.has(word) || !server.textOf(noteId)
        ? []
        : [word],
    );
  }
}

class Device {
  app!: App;
  /** The open editors, and how each one gets a change. */
  private readonly windows = new Map<
    NoteDocProvider,
    (change: NoteBodyChange) => void
  >();
  private isSyncing = false;

  constructor(
    readonly name: string,
    private readonly world: World,
    readonly database: TestDatabase,
  ) {}

  private use<T>(action: () => T): T {
    setTestDatabase(this.database.db);
    return action();
  }

  note(change: string) {
    this.world.log.push(`${this.name} ${change}`);
  }

  rows() {
    return this.database.db.select().from(notes).all();
  }

  docId(noteId: string) {
    return findNoteDoc(this.database.db, noteId)?.docId;
  }

  private get editors(): NoteDocProvider[] {
    return [...this.windows.keys()];
  }

  private notify(change: NoteBodyChange = {}) {
    for (const handler of [...this.windows.values()]) handler(change);
  }

  private openEditor(noteId: string) {
    const { body, provider } = this.app;
    const loaded = body.loadNoteBody(noteId);
    if (loaded.status !== "ready") return;
    let onChange = (_change: NoteBodyChange) => {};
    const editor: NoteDocProvider = new provider.NoteDocProvider(loaded, {
      loadBody: body.loadNoteBody,
      saveBody: (id, doc, origin) => {
        const result = body.saveNoteBody(id, doc, origin);
        if (result.status === "saved") this.notify({ noteId: id });
        return result;
      },
      onBodyChange: (handler) => {
        onChange = handler;
        return () => this.windows.delete(editor);
      },
    });
    this.windows.set(editor, (change) => onChange(change));
  }

  private edit(editor: NoteDocProvider) {
    const { random, removesLines, hasMarkdown } = this.world;
    const { noteId } = editor;
    // A user cannot type in a note that the editor shows as deleted.
    if (!this.rows().some(({ id }) => id === noteId)) return;
    const content = editor.doc.getXmlFragment("default");
    const canRemove = removesLines && !hasMarkdown && content.length > 1;
    if (canRemove && random.chance(0.25)) {
      const at = random.below(content.length);
      this.world.remove(content.get(at).toString());
      content.delete(at, 1);
      this.note(`removes a line of ${noteId}`);
    } else {
      const word = this.world.word(noteId);
      const line =
        content.length > 0 && content.get(random.below(content.length));
      const text = line instanceof Y.XmlElement && line.get(0);
      if (!removesLines && !hasMarkdown && text instanceof Y.XmlText)
        text.insert(random.pick([0, text.length])!, ` ${word} `);
      else
        content.insert(random.below(content.length + 1), [paragraphOf(word)]);
      this.note(`types ${word} in ${noteId}`);
    }
    // The other tests have the unsaved text of a note that changes over.
    if (!this.docId(noteId)) editor.flush();
  }

  private async changeTitle(noteId: string) {
    const word = `title ${this.world.random.below(1000)}`;
    this.note(`names ${noteId} ${word}`);
    await this.app.db.updateNote(
      noteId,
      this.world.random.chance(0.7) ? { title: word } : { icon: word },
    );
    this.notify({ noteId });
  }

  private async delete(noteId: string) {
    this.note(`deletes ${noteId}`);
    // Another edit can win over the delete of a Markdown note.
    const deleted = await this.app.db.deleteNote(noteId);
    this.world.remove(deleted?.content ?? "");
    this.notify({ noteId, deleted: true });
  }

  private async create() {
    const note = await this.app.db.createNote({ title: "", icon: "🌻" });
    this.note(`creates ${note.id}`);
    this.openEditor(note.id);
  }

  /** Something that the user of this device does. */
  async act() {
    await this.use(async () => {
      const { random } = this.world;
      const noteId = random.pick(this.rows())?.id;
      const editor = random.pick(this.editors);
      const kind = random.below(100);
      if (!noteId || kind < 5) await this.create();
      else if (kind < 20) this.openEditor(noteId);
      else if (kind < 60 && editor) this.edit(editor);
      else if (kind < 60) this.openEditor(noteId);
      else if (kind < 75) editor?.flush();
      else if (kind < 82) editor?.destroy();
      else if (kind < 90) await this.changeTitle(noteId);
      else if (kind < 92) await this.delete(noteId);
      else if (kind < 95 && !this.isSyncing) await this.restart();
    });
  }

  async start() {
    await this.use(async () => {
      this.app = await this.world.startApp();
    });
    // Before the first sync, a new note is Markdown.
    if (!this.world.hasMarkdown) await this.sync({ isCalm: true });
  }

  private async restart() {
    this.note("restarts");
    for (const editor of this.editors) editor.destroy();
    await this.start();
  }

  /** A full sync. Other things happen during its requests. */
  async sync({ isCalm = false } = {}) {
    if (this.isSyncing) return;
    this.isSyncing = true;
    const { random, server } = this.world;
    this.note("syncs");
    const offline = () => {
      throw new Error("offline");
    };
    const fetch: typeof server.fetch = async (...request) => {
      if (!isCalm && random.chance(0.05)) offline();
      const reply = await server.fetch(...request);
      if (isCalm) return reply;
      while (random.chance(0.3)) await random.pick(this.world.devices)!.act();
      // The server stored it, but this device does not know.
      if (random.chance(0.08)) {
        this.note("gets no reply");
        offline();
      }
      setTestDatabase(this.database.db);
      return reply;
    };
    try {
      await this.use(() =>
        this.app.helper.syncNotes(
          { accountId: server.accountId, fetch },
          (changed) =>
            this.use(() => {
              if (!changed) this.notify();
              for (const { syncId } of changed ?? [])
                this.notify({ noteId: syncId });
            }),
        ),
      ).catch((error) => {
        if (!String(error).includes("offline")) throw error;
      });
    } finally {
      this.isSyncing = false;
    }
  }

  finish() {
    this.use(() => {
      for (const editor of this.editors) editor.flush();
    });
  }

  close() {
    this.use(() => {
      for (const editor of this.editors) editor.destroy();
    });
  }

  /** What is wrong on this device after everything is quiet. */
  errors(): string[] {
    const { server } = this.world;
    const errors: string[] = [];
    const rows = this.rows();
    const live = [...server.notes.values()].filter(({ payload }) => payload);
    if (rows.length !== live.length)
      errors.push(`has ${rows.length} notes, the server ${live.length}`);
    for (const note of rows) {
      const { id, title, icon, content } = note;
      const payload = server.notes.get(id)?.payload;
      if (
        title !== payload?.title ||
        icon !== payload.icon ||
        content !== payload.body.content ||
        // The Markdown of an old app can have another form.
        `${wordsOf(content)}` !== `${wordsOf(server.docText(id))}`
      )
        errors.push(`differs in ${id}`);
      // A note can stay Markdown until its next change.
      if (![undefined, server.docOf(id).docId].includes(this.docId(id)))
        errors.push(`has another document of ${id}`);
      const words = wordsOf(content);
      if (new Set(words).size !== words.length)
        errors.push(`has text two times in ${id}`);
    }
    for (const editor of this.editors) {
      const note = rows.find(({ id }) => id === editor.noteId);
      const shown = wordsOf(editor.doc.getXmlFragment("default").toString());
      if (note && `${shown}` !== `${wordsOf(note.content)}`)
        errors.push(`shows other text in an editor of ${note.id}`);
    }
    if (this.database.db.select().from(syncOutbox).all().length > 0)
      errors.push("has unsent changes");
    return errors.map((error) => `${this.name} ${error}`);
  }
}

async function play(
  seed: number,
): Promise<{ errors: string[]; log: string[] }> {
  const random = randomFrom(seed);
  const world = new World(random);
  const { server, devices } = world;
  for (let index = 0; index < DEVICES; index++) {
    const database = await createTestDatabase();
    database.db.$client.pragma("synchronous = OFF");
    const device = new Device("ABC"[index], world, database);
    devices.push(device);
    await device.start();
  }
  try {
    for (let step = 0; step < STEPS; step++) {
      const kind = random.below(100);
      if (kind < 25) await random.pick(devices)!.sync();
      else if (kind < 28 && world.hasMarkdown) {
        server.hasDocs = random.chance(0.7);
        world.log.push(`server has documents: ${server.hasDocs}`);
      } else if (kind < 30 && world.hasMarkdown) {
        const syncId = random.pick([...server.notes.keys()]);
        const text = syncId && server.textOf(syncId);
        if (text !== undefined) {
          const word = world.word(syncId!);
          server.pushText(syncId!, `${text}\n${word}\n`);
          world.log.push(`old phone types ${word} in ${syncId}`);
        }
      } else await random.pick(devices)!.act();
    }
    server.hasDocs = true;
    world.log.push("end");
    for (const device of devices) device.finish();
    for (let round = 0; round < 4; round++)
      for (const device of devices) await device.sync({ isCalm: true });

    const errors = devices.flatMap((device) => device.errors());
    errors.push(...world.lostWords().map((word) => `lost ${word}`));
    return { errors, log: world.log };
  } finally {
    for (const device of devices) {
      device.close();
      await device.database.close();
    }
  }
}

describe("random use of notes on several devices", () => {
  beforeEach(() => {
    vi.stubEnv("CORE_API_URL", "https://core.test");
    // The world decides when an editor saves.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it(
    "ends with the same notes everywhere, and no word is lost or there two times",
    { timeout: 3_600_000 },
    async () => {
      const failures: string[] = [];
      for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS; seed++) {
        const { errors, log } = await play(seed);
        if (errors.length === 0) continue;
        failures.push(`seed ${seed}: ${errors.join("; ")}`);
        if (failures.length === 1) console.log(log.join("\n"));
        if (failures.length === 10) break;
      }
      expect(failures).toEqual([]);
    },
  );
});
