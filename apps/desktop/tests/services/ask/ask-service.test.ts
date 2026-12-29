import {
  AskRequestSchema,
  type AskToolOutput,
} from "@amical/api-contracts/apps/v1";
import { eq } from "drizzle-orm";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { stopUnfinishedAskAnswers } from "../../../src/db/ask-chats";
import { summaryViewId } from "../../../src/db/note-views";
import { createNote, deleteNote } from "../../../src/db/notes";
import { askMessages, noteViews } from "../../../src/db/schema";
import { pauseSyncSession } from "../../../src/db/sync";
import { clearUserData } from "../../../src/db/user-data";
import {
  AskModelError,
  type AskAnswerEvent,
  type AskModel,
  type AskQuestion,
} from "../../../src/services/ask/ask-model";
import { AskService } from "../../../src/services/ask/ask-service";
import { NoteTranscriptStore } from "../../../src/services/meeting-notes/transcript-store";
import type { AskChatEvent } from "../../../src/types/ask";
import { viewTextColumns } from "../../helpers/note-docs";
import { createTestDatabase, type TestDatabase } from "../../helpers/test-db";
import { typeNote } from "../../helpers/type-note";
import { setTestDatabase } from "../../setup";

type Part =
  | { text: string }
  | { call: string; input: unknown }
  | Exclude<AskAnswerEvent, { type: "text" }>;

describe("ask service", () => {
  let database: TestDatabase;
  let store: NoteTranscriptStore;
  let service: AskService;
  let noteId: string;
  let questions: AskQuestion[];
  let outputs: AskToolOutput[];
  /** What each next answer gives; a function can wait or throw. */
  let answers: (Part[] | ((signal: AbortSignal) => AsyncIterable<Part>))[];
  let events: AskChatEvent[];

  const model: AskModel = async function* (question, { runTool, signal }) {
    questions.push(question);
    const answer = answers.shift() ?? [{ text: "Fine." }];
    const parts = typeof answer === "function" ? answer(signal) : answer;
    for await (const part of parts) {
      if ("text" in part) yield { type: "text", text: part.text };
      else if ("call" in part)
        outputs.push(await runTool(part.call, part.input));
      else yield part;
    }
  };
  const done = (...noteIds: string[]): Part => ({
    type: "done",
    sources: noteIds.map((noteId) => ({ noteId })),
  });

  beforeEach(async () => {
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
    store = new NoteTranscriptStore();
    questions = [];
    outputs = [];
    answers = [];
    events = [];
    service = new AskService({
      isEnabled: () => true,
      model: async () => model,
      transcripts: store,
    });
    service.on("chat", (_, event) => events.push(event));
    noteId = (await createNote({ title: "Design sync" })).id;
    typeNote(noteId, "Ship the checklist.");
  });
  afterEach(async () => {
    service.close();
    store.close();
    await database.close();
  });

  const ask = (
    text: string,
    options: { chatId?: string; noteIds?: string[] } = {},
  ) =>
    service.send({
      chatId: options.chatId ?? null,
      text,
      noteIds: options.noteIds ?? [noteId],
    }).chatId;
  const answerOf = (chatId: string) =>
    service.getChat(chatId)!.messages.at(-1)!;
  const ended = (chatId: string) =>
    vi.waitFor(() => {
      expect(answerOf(chatId).state).not.toBe("writing");
      return answerOf(chatId);
    });
  /** Text, then nothing until the answer is stopped. */
  const hang = (text: string) =>
    async function* (signal: AbortSignal): AsyncIterable<Part> {
      yield { text };
      await new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      );
    };

  it("answers in a new chat, from the text of the open note", async () => {
    answers = [
      [
        { text: "Ship the check" },
        { text: "list." },
        done(noteId, "nt_made_up"),
      ],
    ];
    const chatId = ask("  What do we ship?\nTell me.  ");

    expect(await ended(chatId)).toMatchObject({
      state: "done",
      text: "Ship the checklist.",
      sources: [{ id: noteId, title: "Design sync", exists: true }],
    });
    expect(questions).toMatchObject([
      {
        chatId,
        history: [],
        question: "  What do we ship?\nTell me.  ",
        notes: [
          {
            noteId,
            title: "Design sync",
            typedText: expect.stringContaining("Ship the checklist."),
            summary: null,
            transcripts: [],
            truncated: false,
          },
        ],
      },
    ]);
    expect(
      AskRequestSchema.safeParse({ ...questions[0], rounds: [] }).error,
    ).toBeUndefined();
    expect(service.listChats()).toMatchObject([
      {
        id: chatId,
        title: "What do we ship? Tell me.",
        notes: [{ id: noteId }],
      },
    ]);
  });

  it("runs the tools that the model asks for", async () => {
    const other = (await createNote({ title: "Larkwood call" })).id;
    typeNote(other, "Larkwood wants 25 seats.");
    const today = new Date().toLocaleDateString("sv");
    const search = { query: "larkwood", limit: null };
    answers = [
      [
        {
          call: "search_notes",
          input: { ...search, limit: 500, from: today, to: today },
        },
        {
          call: "search_notes",
          input: { ...search, from: null, to: "2026-01-01" },
        },
        { call: "get_note", input: { noteId: other } },
        { call: "get_note", input: { noteId: "nt_none" } },
        { call: "search_notes", input: "larkwood" },
        { call: "send_email", input: {} },
        { text: "They want 25 seats." },
        done(other),
      ],
    ];
    const chatId = ask("What did Larkwood ask for?");

    expect(await ended(chatId)).toMatchObject({ sources: [{ id: other }] });
    expect(outputs).toMatchObject([
      { notes: [{ noteId: other, title: "Larkwood call" }], hasMore: false },
      { notes: [], hasMore: false },
      {
        note: {
          typedText: expect.stringContaining("Larkwood wants 25 seats."),
        },
      },
      { note: null },
      { error: "The input is wrong." },
      { error: "There is no such tool." },
    ]);
  });

  it("keeps web pages as sources, and questions to ask next", async () => {
    const page = { url: "https://example.com/event", title: "Launch event" };
    answers = [
      [
        { text: "On Monday." },
        {
          type: "done",
          sources: [page, { url: "file:///etc/hosts" }, { noteId }],
          suggestions: ["Who comes?"],
        },
      ],
    ];
    const chatId = ask("When is it?");
    expect(await ended(chatId)).toMatchObject({
      sources: [page, { id: noteId }],
      suggestions: ["Who comes?"],
    });
    ask("Sure?", { chatId, noteIds: [] });
    await ended(chatId);

    expect(questions[1]).toMatchObject({
      notes: [],
      history: [
        { role: "user", text: "When is it?" },
        { role: "assistant", text: "On Monday.", sources: [page, { noteId }] },
      ],
    });
    expect(service.listChats()).toHaveLength(1);
  });

  it("shows the app that is read, until the next text", async () => {
    answers = [
      async function* (signal) {
        yield { type: "activity", name: "Google Calendar" };
        yield* hang("On Monday.")(signal);
      },
    ];
    ask("When is it?");

    await vi.waitFor(() =>
      expect(events.at(-1)).toMatchObject({
        kind: "answer",
        text: "On Monday.",
        activity: undefined,
      }),
    );
  });

  it("keeps the text of a stopped answer, and can write it again", async () => {
    answers = [hang("The first half"), [{ text: "All of it." }]];
    const chatId = ask("Tell me");
    await vi.waitFor(() =>
      expect(answerOf(chatId).text).toBe("The first half"),
    );
    expect(() => ask("More", { chatId })).toThrow();
    service.stop(chatId);

    expect(answerOf(chatId)).toMatchObject({
      state: "stopped",
      text: "The first half",
    });
    service.regenerate(chatId);
    expect(await ended(chatId)).toMatchObject({
      state: "done",
      text: "All of it.",
    });
    expect(service.getChat(chatId)!.messages).toHaveLength(2);
  });

  it("says why an answer failed", async () => {
    const error = {
      code: "QUOTA_EXCEEDED",
      localizedMessage: { locale: "en", message: "Not today." },
    };
    answers = [
      // eslint-disable-next-line require-yield
      async function* () {
        throw new AskModelError(error);
      },
      [done()],
    ];
    const chatId = ask("Hello");
    expect(await ended(chatId)).toMatchObject({
      state: "failed",
      error,
    });
    service.regenerate(chatId);
    expect(await ended(chatId)).toMatchObject({
      state: "failed",
      error: { code: "no_answer" },
    });
  });

  it("keeps an answer when a new one gives no text", async () => {
    answers = [
      [{ text: "Yes." }, done(noteId)],
      // eslint-disable-next-line require-yield
      async function* () {
        throw new AskModelError("network");
      },
    ];
    const chatId = ask("Is it ready?");
    const answer = await ended(chatId);
    expect(answer).toMatchObject({ text: "Yes.", sources: [{ id: noteId }] });
    service.regenerate(chatId);
    expect(answerOf(chatId)).toMatchObject({ state: "writing", text: "" });
    expect(await ended(chatId)).toEqual({
      ...answer,
      state: "failed",
      error: { code: "network" },
    });
  });

  it("keeps an answer when a new one fails after some text", async () => {
    answers = [
      [{ text: "Yes." }, done(noteId)],
      async function* () {
        yield { text: "Well" };
        throw new AskModelError("network");
      },
    ];
    const chatId = ask("Is it ready?");
    const answer = await ended(chatId);
    service.regenerate(chatId);
    expect(await ended(chatId)).toEqual({
      ...answer,
      state: "failed",
      error: { code: "network" },
    });
  });

  it("shows the new text when a new answer is cut", async () => {
    const cut = (text: string) =>
      async function* (): AsyncIterable<Part> {
        yield { text };
        throw new AskModelError("cut_short");
      };
    answers = [cut("Half an"), cut("Now a longer half")];
    const chatId = ask("Is it ready?");
    expect(await ended(chatId)).toMatchObject({ text: "Half an" });
    service.regenerate(chatId);
    expect(await ended(chatId)).toMatchObject({
      state: "failed",
      text: "Now a longer half",
      error: { code: "cut_short" },
    });
  });

  it("deletes a chat while its answer is written", async () => {
    answers = [hang("Text")];
    const chatId = ask("Hello");
    await vi.waitFor(() => expect(questions).toHaveLength(1));
    service.delete(chatId);

    expect(events.at(-1)).toEqual({ kind: "deleted" });
    expect(service.listChats()).toEqual([]);
    expect(database.db.select().from(askMessages).all()).toEqual([]);
    // The next question of a window that still has the id.
    expect(ask("Again", { chatId })).not.toBe(chatId);
  });

  it("shows a deleted note by the title that it had", async () => {
    const chatId = ask("Hello");
    await ended(chatId);
    await deleteNote(noteId);

    expect(service.getChat(chatId)!.messages[0].notes).toEqual([
      { id: noteId, title: "Design sync", exists: false },
    ]);
  });

  it("stops the answers of the last run of the app", async () => {
    answers = [hang("Text")];
    const chatId = ask("Hello");
    // The app ends without a close.
    service["runs"].clear();
    stopUnfinishedAskAnswers();

    expect(answerOf(chatId).state).toBe("stopped");
  });

  it("reads a meeting in the order of its time", async () => {
    const recording = {
      id: "rec_a",
      startedAtMs: new Date(2026, 11, 22, 10).getTime(),
      tracks: ["mic", "system"],
      pauses: [],
    };
    const line = (
      seq: number,
      track: string,
      minute: number,
      text: string,
    ) => ({
      seq,
      track,
      startMs: minute * 60_000,
      text,
    });
    // As a local transcript is saved.
    const segments = [
      line(1, "mic", 0, "When do we ship?"),
      line(2, "mic", 2, "Good."),
      line(3, "system", 1, "On Monday."),
    ];
    vi.spyOn(store, "forNote").mockReturnValue([
      { recording, transcript: { rev: 1, lastSeq: 3 } },
    ] as unknown as ReturnType<typeof store.forNote>);
    vi.spyOn(store, "segments").mockReturnValue(
      segments as unknown as ReturnType<typeof store.segments>,
    );
    await ended(ask("What did they say?"));

    expect(questions[0].notes[0].transcripts[0].text).toBe(
      "[10:00] You: When do we ship?\n[10:01] Others: On Monday.\n[10:02] You: Good.",
    );
  });

  it("gives the model the summary of a note", async () => {
    const summary = "The team ships on Monday.";
    database.db
      .insert(noteViews)
      .values({
        id: summaryViewId(noteId),
        noteId,
        language: "auto",
        createdAt: 1,
        revision: 1,
        ...viewTextColumns(summary),
      })
      .run();
    await ended(ask("Hello"));

    expect(questions[0].notes[0].summary).toBe(summary);
  });

  it("deletes the chats with the data of the user", async () => {
    await ended(ask("Hello"));
    clearUserData();

    expect(service.listChats()).toEqual([]);
    expect(
      database.db
        .select()
        .from(askMessages)
        .where(eq(askMessages.role, "user"))
        .all(),
    ).toEqual([]);
  });
});
