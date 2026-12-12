import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  endGeneration,
  listNoteGenerations,
  type GenerationProducer,
} from "../../../src/db/note-generations";
import { saveNoteViewBody } from "../../../src/db/note-views";
import { createNote, getNoteTitle, updateNote } from "../../../src/db/notes";
import {
  noteGenerations,
  noteRecordings,
  noteTranscripts,
  noteTranscriptSegments,
  noteViews,
} from "../../../src/db/schema";
import { pauseSyncSession } from "../../../src/db/sync";
import { NoteGenerationService } from "../../../src/services/meeting-notes/generation-service";
import type { NoteLanguageModel } from "../../../src/services/meeting-notes/language-model-client";
import type {
  NoteResultProducer,
  ReportGeneration,
} from "../../../src/services/meeting-notes/result-producer";
import { NoteTranscriptStore } from "../../../src/services/meeting-notes/transcript-store";
import { createTestDatabase, type TestDatabase } from "../../helpers/test-db";
import { setTestDatabase } from "../../setup";

/** A producer whose runs end when the test says so. */
class FakeProducer implements NoteResultProducer {
  readonly runs: string[] = [];
  readonly cancels: string[] = [];

  constructor(
    readonly mode: GenerationProducer,
    private readonly report: ReportGeneration,
  ) {}

  run(generationId: string): void {
    this.runs.push(generationId);
  }
  cancel(generationId: string): void {
    this.cancels.push(generationId);
    if (endGeneration(generationId, "cancelled")) this.report(generationId);
  }
  isRunning(generationId: string): boolean {
    return this.runs.includes(generationId);
  }
  close(): void {}

  finish(generationId: string, text: string): void {
    endGeneration(generationId, "done", {
      resultContent: text,
      resultFormat: "markdown",
      suggestedTitle: "Design sync",
    });
    this.report(generationId);
  }
}

describe("note generation service", () => {
  let database: TestDatabase;
  let store: NoteTranscriptStore;
  let service: NoteGenerationService;
  let local: FakeProducer;
  let cloud: FakeProducer;
  let noteId: string;
  let languageModel: NoteLanguageModel["status"];
  let signedIn: boolean;
  const viewBodyChanged = vi.fn();
  const changed = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
    store = new NoteTranscriptStore();
    noteId = (await createNote({ title: "Note - Dec 10" })).id;
    languageModel = "ready";
    signedIn = false;
    service = new NoteGenerationService({
      transcripts: store,
      languageModelStatus: async () => languageModel,
      isSignedIn: () => signedIn,
      producers: (report) => {
        local = new FakeProducer("local", report);
        cloud = new FakeProducer("cloud", report);
        return { local, cloud };
      },
      viewBodyChanged,
      setNoteTitle: (id, title) => updateNote(id, { title }),
    });
    service.on("changed", changed);
  });
  afterEach(async () => {
    store.close();
    await database.close();
  });

  /** A recording; with a transcript state, also its transcript with text. */
  const addRecording = (
    id: string,
    transcript: { state: string; outcome?: string } | null = {
      state: "final",
      outcome: "ok",
    },
    processing: "local" | "cloud" = "local",
  ) => {
    database.db
      .insert(noteRecordings)
      .values({
        id,
        noteId,
        processing,
        startedAtMs: database.db.select().from(noteRecordings).all().length,
        durationMs: 60_000,
        tracks: ["mic"],
        audioState: "on_device",
      })
      .run();
    if (!transcript) return;
    const rev = processing === "local" ? 1 : 0;
    database.db
      .insert(noteTranscripts)
      .values({
        recordingId: id,
        rev,
        origin: processing === "local" ? "local" : "cloud_live",
        updatedAtMs: 1,
        ...transcript,
      })
      .run();
    database.db
      .insert(noteTranscriptSegments)
      .values({
        recordingId: id,
        rev,
        seq: 1,
        track: "mic",
        startMs: 0,
        endMs: 1000,
        text: "hello",
      })
      .run();
  };
  const finishTranscript = (recordingId: string) =>
    database.db
      .update(noteTranscripts)
      .set({ state: "final", outcome: "ok" })
      .where(eq(noteTranscripts.recordingId, recordingId))
      .run();
  const runs = () =>
    listNoteGenerations(noteId).map(({ trigger, state, inputs }) => ({
      trigger,
      state,
      read: inputs.transcripts.map(({ recordingId }) => recordingId),
    }));
  const choice = async () => {
    await service.reconcile(noteId);
    const producer = service.chooseProducer(noteId);
    return producer.ok ? producer.producer : producer.reason;
  };
  /** The note has a summary of rec_a. */
  const withSummary = async () => {
    addRecording("rec_a");
    await service.reconcile(noteId);
    local.finish(local.runs[0]!, "Summary one\n");
  };

  describe("chooses the producer from where the transcripts are", () => {
    it("none for a note with no recording and no summary", async () => {
      expect(await choice()).toBe("not_meeting_note");
      expect(runs()).toEqual([]);
    });

    it("local when a recording is local and all text is on this device", async () => {
      addRecording("rec_a");
      addRecording("rec_live", { state: "running" }, "cloud");
      expect(await choice()).toBe("local");
    });

    it("no run yet, when the server has every recording", async () => {
      addRecording("rec_a", { state: "running" }, "cloud");
      expect(await choice()).toBe("signed_out");
      signedIn = true;
      expect(await choice()).toBe("not_ready");
      expect(runs()).toEqual([]);
    });

    it("none here when text is on another device", async () => {
      addRecording("rec_a");
      addRecording("rec_cloud", null, "cloud");
      expect(await choice()).toBe("transcript_on_other_device");

      database.db.delete(noteRecordings).run();
      database.db
        .insert(noteViews)
        .values({
          id: noteId,
          noteId,
          schemaVersion: 1,
          kind: "summary",
          language: "auto",
          editMode: "sync",
          bodyFormat: "markdown",
          content: "From another device\n",
          generationId: "gen_other",
          createdAt: 1,
          updatedAt: 1,
          revision: 1,
        })
        .run();
      expect(await choice()).toBe("transcript_on_other_device");
      expect(runs()).toEqual([]);
    });

    it("local, but not without a language model", async () => {
      addRecording("rec_a");
      languageModel = "no_language_model";
      expect(await choice()).toBe("no_language_model");
      languageModel = "local_models_unsupported";
      expect(await choice()).toBe("local_models_unsupported");
      expect(runs()).toEqual([]);

      // The summary starts by itself when a model is set.
      languageModel = "ready";
      expect(await choice()).toBe("local");
      expect(runs()).toMatchObject([{ trigger: "auto", state: "queued" }]);
    });

    it("local, and waits while no transcript is final", async () => {
      addRecording("rec_a", { state: "running" });
      expect(await choice()).toBe("no_transcript");
      expect(runs()).toEqual([]);
    });
  });

  it("starts one run for a final transcript that no run has read, and writes its result into the view", async () => {
    addRecording("rec_a");
    await service.reconcile(noteId);
    await service.reconcile(noteId);
    expect(runs()).toEqual([
      { trigger: "auto", state: "queued", read: ["rec_a"] },
    ]);
    expect(local.runs).toHaveLength(1);

    changed.mockClear();
    local.finish(local.runs[0]!, "Summary one\n");
    expect(viewBodyChanged).toHaveBeenCalledWith(noteId);
    expect(changed).toHaveBeenCalledWith({ noteId });
    expect(service.stateForNote(noteId)).toMatchObject({
      view: { id: noteId, language: "auto", edited: false },
      generation: null,
      update: null,
      suggestedTitle: { title: "Design sync", forTitle: "Note - Dec 10" },
      producer: { ok: true, producer: "local" },
    });

    // No second run for the recording.
    await service.reconcile(noteId);
    expect(local.runs).toHaveLength(1);

    await service.useSuggestedTitle(noteId);
    expect(getNoteTitle(noteId)).toBe("Design sync");
    expect(service.stateForNote(noteId).suggestedTitle).toMatchObject({
      forTitle: "Note - Dec 10",
    });
  });

  it("starts no automatic run after Delete summary, until there is a new recording", async () => {
    await withSummary();
    service.deleteView(noteId);
    expect(service.stateForNote(noteId).view).toBeNull();
    expect(viewBodyChanged).toHaveBeenLastCalledWith(noteId);

    await service.reconcile(noteId);
    expect(local.runs).toHaveLength(1);

    addRecording("rec_b");
    await service.reconcile(noteId);
    expect(runs().at(-1)).toEqual({
      trigger: "auto",
      state: "queued",
      read: ["rec_a", "rec_b"],
    });
  });

  it("keeps a request that waits for a transcript, and starts it when the transcript is final", async () => {
    await withSummary();
    addRecording("rec_b", { state: "running" });
    await service.requestGeneration({
      noteId,
      trigger: "regenerate",
      language: "de",
    });
    expect(runs().at(-1)).toEqual({
      trigger: "regenerate",
      state: "waiting_transcript",
      read: [],
    });
    expect(local.runs).toHaveLength(1);
    expect(service.stateForNote(noteId).generation).toMatchObject({
      trigger: "regenerate",
      state: "waiting_transcript",
    });

    // What the event of the transcript store does.
    finishTranscript("rec_b");
    await service.reconcile(noteId);
    expect(runs().at(-1)).toEqual({
      trigger: "regenerate",
      state: "queued",
      read: ["rec_a", "rec_b"],
    });
    expect(local.runs).toHaveLength(2);

    local.finish(local.runs[1]!, "Summary of both\n");
    expect(service.stateForNote(noteId)).toMatchObject({
      view: { language: "de", edited: false },
      generation: null,
    });
    // No automatic run for the recording that the request read.
    await service.reconcile(noteId);
    expect(local.runs).toHaveLength(2);
  });

  it("has one run per view: a new request ends the open one", async () => {
    await withSummary();
    const request = {
      noteId,
      trigger: "regenerate",
      language: "auto",
    } as const;
    await service.requestGeneration(request);
    await service.requestGeneration(request);
    expect(local.cancels).toEqual([local.runs[1]]);
    expect(runs().map(({ state }) => state)).toEqual([
      "done",
      "cancelled",
      "queued",
    ]);
  });

  it("offers the result of a later recording as an update when the user edited the summary", async () => {
    await withSummary();
    saveNoteViewBody(noteId, "My own text\n", 1);
    addRecording("rec_b");
    await service.reconcile(noteId);
    expect(runs().at(-1)).toMatchObject({ trigger: "update" });
    local.finish(local.runs[1]!, "Summary of both\n");

    const { update, view } = service.stateForNote(noteId);
    expect(view).toMatchObject({ edited: true });
    expect(update).toEqual({ id: local.runs[1] });
    expect(viewBodyChanged).toHaveBeenCalledTimes(1);

    service.applyUpdate(update!.id);
    expect(service.stateForNote(noteId)).toMatchObject({
      view: { edited: false },
      update: null,
    });
    expect(viewBodyChanged).toHaveBeenCalledTimes(2);
  });

  it("replaces edits with the result of a request that the user confirmed", async () => {
    await withSummary();
    saveNoteViewBody(noteId, "My own text\n", 1);
    await service.requestGeneration({
      noteId,
      trigger: "regenerate",
      language: "auto",
      confirmed: true,
    });
    local.finish(local.runs[1]!, "Summary two\n");
    expect(service.stateForNote(noteId)).toMatchObject({
      view: { edited: false },
      update: null,
    });
  });

  it("goes on with an open run after a restart, and tries a failed run again with what it wrote", async () => {
    addRecording("rec_a");
    await service.reconcile(noteId);
    const [first] = local.runs;
    const partials = [{ range: "notes" as const, text: "digest" }];
    database.db
      .update(noteGenerations)
      .set({ state: "running", partials, modelId: "model-a" })
      .run();
    // A new run of the app: no run of the row goes on.
    local.runs.length = 0;
    await service.reconcile(noteId);
    expect(local.runs).toEqual([first]);

    endGeneration(first!, "failed", { errorCode: "model_failed" });
    expect(service.stateForNote(noteId).failed).toEqual({
      id: first,
      code: "model_failed",
    });
    // A failed run is not started again by itself.
    await service.reconcile(noteId);
    expect(local.runs).toEqual([first]);

    service.retry(first!);
    const [, retried] = listNoteGenerations(noteId);
    expect(retried).toMatchObject({
      state: "queued",
      trigger: "auto",
      partials,
      modelId: "model-a",
      inputs: { transcripts: [{ recordingId: "rec_a", rev: 1 }] },
    });
    expect(local.runs).toEqual([first, retried!.id]);
    expect(service.stateForNote(noteId).failed).toBeNull();
  });
});
