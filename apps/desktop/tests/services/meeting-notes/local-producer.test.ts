import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  getNoteGeneration,
  insertNoteGeneration,
} from "../../../src/db/note-generations";
import { listNoteRecordings } from "../../../src/db/note-recordings";
import { summaryViewId } from "../../../src/db/note-views";
import { createNote } from "../../../src/db/notes";
import {
  noteRecordings,
  noteTranscripts,
  noteTranscriptSegments,
} from "../../../src/db/schema";
import { pauseSyncSession } from "../../../src/db/sync";
import type {
  GenerateRequest,
  GenerateResult,
  NoteLanguageModel,
} from "../../../src/services/meeting-notes/language-model-client";
import { LocalResultProducer } from "../../../src/services/meeting-notes/local-producer";
import { NoteTranscriptStore } from "../../../src/services/meeting-notes/transcript-store";
import { typeNote } from "../../helpers/type-note";
import { createTestDatabase, type TestDatabase } from "../../helpers/test-db";
import { setTestDatabase } from "../../setup";

describe("local result producer", () => {
  let database: TestDatabase;
  let store: NoteTranscriptStore;
  let producer: LocalResultProducer;
  let noteId: string;
  let model: NoteLanguageModel;
  /** The model calls that run; a test ends each one. */
  let calls: {
    request: GenerateRequest;
    end: (text: string) => void;
  }[];
  const report = vi.fn();
  /** The time of day of a moment, in the time zone of the test run. */
  const clock = (ms: number) => {
    const time = new Date(ms);
    const two = (value: number) => String(value).padStart(2, "0");
    return `${two(time.getHours())}:${two(time.getMinutes())}`;
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
    store = new NoteTranscriptStore();
    noteId = (await createNote({ title: "Meeting" })).id;
    typeNote(noteId, "Ask about step 3.\n");
    calls = [];
    model = {
      status: "ready",
      client: {
        modelId: "model-a",
        provider: null,
        generate: (request) =>
          new Promise<GenerateResult>((resolve) => {
            calls.push({
              request,
              end: (text) =>
                resolve({
                  text,
                  stopReason: "stop",
                  inputTokens: 1,
                  outputTokens: 1,
                }),
            });
          }),
      },
    };
    producer = new LocalResultProducer({
      languageModel: {
        noteLanguageModel: async () => model,
        generateForNote: (client, request) => client.generate(request),
      },
      transcripts: store,
      report,
    });

    database.db
      .insert(noteRecordings)
      .values({
        id: "rec_a",
        noteId,
        processing: "local",
        startedAtMs: 0,
        durationMs: 120_000,
        tracks: ["mic", "system"],
        audioState: "on_device",
        // What comes after the first minute was said an hour later.
        pauses: [{ atMs: 60_000, pausedMs: 3_600_000 }],
      })
      .run();
    database.db
      .insert(noteTranscripts)
      .values({
        recordingId: "rec_a",
        rev: 1,
        origin: "local",
        state: "final",
        outcome: "ok",
        language: "de",
        updatedAtMs: 1,
      })
      .run();
    const segment = { recordingId: "rec_a", rev: 1, endMs: 1 };
    database.db
      .insert(noteTranscriptSegments)
      .values([
        { ...segment, seq: 1, track: "mic", startMs: 0, text: " Hello." },
        { ...segment, seq: 2, track: "mic", startMs: 100_000, text: "Bye." },
        { ...segment, seq: 3, track: "system", startMs: 90_000, text: "Hi." },
      ])
      .run();
  });
  afterEach(async () => {
    store.close();
    await database.close();
  });

  const addRun = () =>
    insertNoteGeneration({
      id: crypto.randomUUID(),
      noteId,
      viewId: summaryViewId(noteId),
      producer: "local",
      trigger: "auto",
      language: "auto",
      inputs: { transcripts: [{ recordingId: "rec_a", rev: 1 }] },
      state: "queued",
    }).id;
  const firstCall = () => vi.waitFor(() => expect(calls).toHaveLength(1));

  it("writes the summary of the transcripts and the notes into the row of the run", async () => {
    const id = addRun();
    producer.run(id);
    producer.run(id);
    await firstCall();
    expect(getNoteGeneration(id)).toMatchObject({
      state: "running",
      modelId: "model-a",
    });
    const { user } = calls[0]!.request;
    // In the order of time, not in the order of the store.
    expect(user).toContain(
      [
        `[${clock(0)}] You: Hello.`,
        `[${clock(3_690_000)}] Others: Hi.`,
        `[${clock(3_700_000)}] You: Bye.`,
      ].join("\n"),
    );
    expect(user).toContain("Ask about step 3.");

    calls[0]!.end("TITLE: Greetings\n\nThey said hello.");
    await vi.waitFor(() => expect(producer.isRunning(id)).toBe(false));
    expect(calls).toHaveLength(1);
    expect(getNoteGeneration(id)).toMatchObject({
      state: "done",
      resultContent: "They said hello.",
      suggestedTitle: "Greetings",
      appliedAtMs: null,
    });
    expect(listNoteRecordings(noteId)[0]!.summarizedAtMs).not.toBeNull();
    expect(report).toHaveBeenLastCalledWith(id);
  });

  it("ends a run at once on cancel, and drops the result of the call that ran", async () => {
    const id = addRun();
    producer.run(id);
    await firstCall();
    producer.cancel(id);
    expect(getNoteGeneration(id)!.state).toBe("cancelled");
    expect(calls[0]!.request.signal?.aborted).toBe(true);

    calls[0]!.end("TITLE: Late\n\nLate text.");
    await vi.waitFor(() => expect(producer.isRunning(id)).toBe(false));
    expect(getNoteGeneration(id)).toMatchObject({
      state: "cancelled",
      resultContent: null,
    });
  });

  it("fails a run when the language model is gone or gives an error", async () => {
    model = { status: "no_language_model" };
    const noModel = addRun();
    producer.run(noModel);
    await vi.waitFor(() =>
      expect(getNoteGeneration(noModel)).toMatchObject({
        state: "failed",
        errorCode: "no_language_model",
      }),
    );

    // As the local engine, OpenAI, OpenRouter and Ollama say it.
    const tooLong = [
      new Error("Prompt has 9000 tokens; context size is 8192"),
      new Error("Your input exceeds the context window of this model."),
      Object.assign(new Error("Provider returned error"), {
        responseBody: "This endpoint's maximum context length is 8192 tokens.",
      }),
      new Error(
        'Ollama API error: 400 {"error":"the input length exceeds the context length"}',
      ),
    ];
    for (const [error, errorCode] of [
      [new Error("No credit"), "provider_failed"] as const,
      ...tooLong.map((error) => [error, "context_overflow"] as const),
    ]) {
      model = {
        status: "ready",
        client: {
          modelId: "provider-model",
          provider: "OpenRouter",
          generate: async () => {
            throw error;
          },
        },
      };
      const id = addRun();
      producer.run(id);
      await vi.waitFor(() =>
        expect(getNoteGeneration(id)).toMatchObject({
          state: "failed",
          errorCode,
          // The user sees what the provider answered.
          errorText:
            errorCode === "provider_failed"
              ? { provider: "OpenRouter", message: "No credit" }
              : null,
        }),
      );
    }
  });
});
