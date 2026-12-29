import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { searchNotes } from "../../src/db/note-search";
import { summaryViewId } from "../../src/db/note-views";
import { createNote } from "../../src/db/notes";
import {
  noteRecordings,
  notes,
  noteTranscripts,
  noteTranscriptSegments,
  noteViews,
} from "../../src/db/schema";
import { pauseSyncSession } from "../../src/db/sync";
import { viewTextColumns } from "../helpers/note-docs";
import { createTestDatabase, type TestDatabase } from "../helpers/test-db";
import { setTestDatabase } from "../setup";

describe("note search", () => {
  let database: TestDatabase;

  beforeEach(async () => {
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
  });
  afterEach(() => database.close());

  let created = 0;
  /** Each note is newer than the one before it. */
  const addNote = async (title: string, content = "") => {
    const { id } = await createNote({ title });
    const updatedAt = new Date(2026, 0, 1, 0, ++created);
    database.db
      .update(notes)
      .set({ content, updatedAt })
      .where(eq(notes.id, id))
      .run();
    return id;
  };
  const addSummary = (noteId: string, content: string) =>
    database.db
      .insert(noteViews)
      .values({
        id: summaryViewId(noteId),
        noteId,
        language: "auto",
        createdAt: 1,
        revision: 1,
        ...viewTextColumns(content),
      })
      .run();
  const addTranscript = (
    noteId: string,
    recordingId: string,
    rev: number,
    lines: string[],
  ) => {
    database.db
      .insert(noteRecordings)
      .values({
        id: recordingId,
        noteId,
        processing: "local",
        startedAtMs: 1,
        tracks: ["mic"],
        audioState: "on_device",
      })
      .onConflictDoNothing()
      .run();
    database.db
      .insert(noteTranscripts)
      .values({
        recordingId,
        rev,
        origin: rev === 0 ? "cloud_live" : "local",
        state: rev === 0 ? "running" : "final",
        updatedAtMs: 1,
      })
      .run();
    database.db
      .insert(noteTranscriptSegments)
      .values(
        lines.map((text, index) => ({
          recordingId,
          rev,
          seq: index + 1,
          track: "mic" as const,
          startMs: index * 1000,
          text,
        })),
      )
      .run();
  };
  const search = async (query: string, limit = 10) =>
    (await searchNotes({ query, limit })).notes;
  const idsOf = async (query: string) =>
    (await search(query)).map(({ noteId }) => noteId);

  it("finds words in the title, the text, the summary and the transcript", async () => {
    const title = await addNote("Larkwood call");
    const text = await addNote("Monday", "Ask Larkwood about seats.");
    const summary = await addNote("Tuesday");
    addSummary(summary, "The team spoke with LARKWOOD.");
    const spoken = await addNote("Wednesday");
    addTranscript(spoken, "rec_a", 1, ["Hello.", "Larkwood wants a pilot."]);
    await addNote("Something else", "Nothing here.");

    expect((await idsOf("larkwood")).sort()).toEqual(
      [title, text, summary, spoken].sort(),
    );
    // The title says what a note is about.
    expect((await idsOf("larkwood"))[0]).toBe(title);
  });

  it("finds words of any script and case", async () => {
    const japanese = await addNote("メモ");
    addTranscript(japanese, "rec_a", 1, ["明日の会議は十時です"]);
    const russian = await addNote("Заметка");
    addTranscript(russian, "rec_b", 1, ["Поговорим про Бюджет завтра"]);

    expect(await idsOf("会議")).toEqual([japanese]);
    expect(await idsOf("бюджет")).toEqual([russian]);
  });

  it("puts a note with a rare word before notes with a common word", async () => {
    const rare = await addNote("One", "The pricing page and the budget.");
    await addNote("Two", "The team and the plan.");
    await addNote("Three", "The other plan.");

    expect((await idsOf("the pricing"))[0]).toBe(rare);
  });

  it("gives the text around the match", async () => {
    const note = await addNote("Long meeting");
    addTranscript(note, "rec_a", 1, [
      ...Array.from({ length: 40 }, (_, i) => `${"filler ".repeat(40)}${i}.`),
      "We agreed on forty seats.",
      "It starts in February.",
    ]);
    const typed = await addNote("Long note", `${"x ".repeat(2000)}zebra end`);

    const [spoken] = await search("seats", 1);
    expect(spoken).toMatchObject({ noteId: note, title: "Long meeting" });
    expect(spoken.passage).toContain("We agreed on forty seats. It starts");
    expect((await search("zebra", 1))[0]).toMatchObject({ noteId: typed });
    expect((await search("zebra", 1))[0].passage).toContain("zebra end");
    // Also when another word is in the title.
    const [both] = await search("note zebra", 1);
    expect(both.passage).toContain("zebra end");
  });

  it("does not read the live text of a recording that has a final transcript", async () => {
    const note = await addNote("Meeting");
    addTranscript(note, "rec_a", 0, ["lark would"]);
    addTranscript(note, "rec_a", 1, ["Larkwood"]);

    expect(await idsOf("would")).toEqual([]);
    expect(await idsOf("larkwood")).toEqual([note]);
  });

  it("lists the most recent notes for an empty query", async () => {
    await addNote("Old");
    const middle = await addNote("Middle", "Some text.");
    const newest = await addNote("Newest");
    addTranscript(newest, "rec_a", 1, ["First words."]);

    expect(await search(" ", 2)).toMatchObject([
      { noteId: newest, passage: "First words." },
      { noteId: middle, passage: "Some text." },
    ]);
  });

  it("does not find the notes of another account", async () => {
    const note = await addNote("Larkwood");
    database.db
      .update(notes)
      .set({ accountId: "someone-else" })
      .where(eq(notes.id, note))
      .run();
    addTranscript(note, "rec_a", 1, ["Larkwood"]);

    expect(await idsOf("larkwood")).toEqual([]);
  });
});
