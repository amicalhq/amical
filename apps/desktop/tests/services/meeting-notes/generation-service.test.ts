import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  endGeneration,
  listNoteGenerations,
  type GenerationProducer,
} from "../../../src/db/note-generations";
import {
  getNoteView,
  saveNoteViewBody,
  summaryViewId,
} from "../../../src/db/note-views";
import {
  createNote,
  getNoteById,
  setNoteTitleIfEmpty,
  updateNote,
} from "../../../src/db/notes";
import { updateSettingsSection } from "../../../src/db/app-settings";
import {
  noteGenerations,
  noteRecordings,
  notes,
  noteTranscripts,
  noteTranscriptSegments,
  noteViews,
  syncItemState,
  syncOutbox,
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

  fail(generationId: string): void {
    endGeneration(generationId, "failed", { errorCode: "llm_failed" });
    this.report(generationId);
  }

  finish(generationId: string, text: string): void {
    endGeneration(generationId, "done", {
      resultContent: text,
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
  let viewId: string;
  let languageModel: NoteLanguageModel["status"];
  let signedIn: boolean;
  const viewBodyChanged = vi.fn();
  const pullNow = vi.fn();
  let flushSync: () => void;
  const changed = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
    store = new NoteTranscriptStore();
    noteId = (await createNote({ title: "" })).id;
    languageModel = "ready";
    signedIn = false;
    flushSync = () => {};
    viewId = summaryViewId(noteId);
    service = makeService();
    service.on("changed", changed);
  });
  /** A run of the app; local and cloud are its producers. */
  const makeService = () =>
    new NoteGenerationService({
      transcripts: store,
      languageModelStatus: async () => languageModel,
      isSignedIn: () => signedIn,
      producers: (report) => {
        local = new FakeProducer("local", report);
        cloud = new FakeProducer("cloud", report);
        return { local, cloud };
      },
      viewBodyChanged,
      setNoteTitleIfEmpty,
      pullNow,
      flushSync: async () => flushSync(),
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
  const viewText = () => getNoteView(viewId)?.content;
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

    it("cloud when every recording goes to the server; no run before it has the audio", async () => {
      addRecording("rec_a", { state: "running" }, "cloud");
      expect(await choice()).toBe("signed_out");
      signedIn = true;
      expect(await choice()).toBe("cloud");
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
          id: viewId,
          noteId,
          schemaVersion: 1,
          language: "auto",
          bodyFormat: "markdown",
          content: "From another device\n",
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
    expect(viewBodyChanged).toHaveBeenCalledWith(viewId);
    expect(changed).toHaveBeenCalledWith({ noteId });
    expect(service.stateForNote(noteId)).toMatchObject({
      view: { id: viewId, language: "auto", edited: false },
      generation: null,
      producer: { ok: true, producer: "local" },
    });
    // The note had no title.
    expect((await getNoteById(noteId))?.title).toBe("Design sync");

    // No second run for the recording.
    await service.reconcile(noteId);
    expect(local.runs).toHaveLength(1);
  });

  it("keeps a title that the user set", async () => {
    await updateNote(noteId, { title: "Weekly" });
    addRecording("rec_a");
    await service.reconcile(noteId);
    local.finish(local.runs[0]!, "Summary one\n");
    expect(service.stateForNote(noteId).view).not.toBeNull();
    expect((await getNoteById(noteId))?.title).toBe("Weekly");
  });

  describe("cloud summaries", () => {
    const ACCOUNT = "acct_a";
    const viewIdentity = () => ({
      scopeType: "user" as const,
      scopeId: ACCOUNT,
      collection: "note_view" as const,
      syncId: viewId,
    });
    beforeEach(async () => {
      signedIn = true;
      await updateSettingsSection("auth", {
        isAuthenticated: true,
        idToken: null,
        accessToken: null,
        refreshToken: null,
        expiresAt: null,
        userInfo: { sub: ACCOUNT },
      });
      database.db.update(notes).set({ accountId: ACCOUNT }).run();
    });
    const uploaded = (id: string) =>
      database.db
        .update(noteRecordings)
        .set({ audioState: "sent" })
        .where(eq(noteRecordings.id, id))
        .run();
    /** The view as the server wrote it, with the text of a run. */
    const serverView = (generationId: string, content: string) =>
      database.db
        .insert(noteViews)
        .values({
          id: viewId,
          noteId,
          accountId: ACCOUNT,
          schemaVersion: 1,
          language: "auto",
          bodyFormat: "markdown",
          content,
          generationId,
          createdAt: 1,
          updatedAt: 1,
          revision: 1,
        })
        // A new text gets a new revision, as in writeViewRow.
        .onConflictDoUpdate({
          target: noteViews.id,
          set: { content, revision: sql`${noteViews.revision} + 1` },
        })
        .run();

    it("asks once for the automatic run after the server has the audio, and pulls its result", async () => {
      addRecording("rec_a", { state: "running" }, "cloud");
      await service.reconcile(noteId);
      expect(cloud.runs).toEqual([]);

      uploaded("rec_a");
      await service.reconcile(noteId);
      await service.reconcile(noteId);
      expect(runs()).toEqual([
        { trigger: "auto", state: "queued", read: ["rec_a"] },
      ]);
      expect(cloud.runs).toHaveLength(1);

      cloud.finish(cloud.runs[0]!, "Cloud summary\n");
      // The server writes the view; the app pulls it and writes nothing.
      expect(pullNow).toHaveBeenCalledTimes(1);
      expect(getNoteView(viewId)).toBeNull();
      expect(viewBodyChanged).not.toHaveBeenCalled();
      expect((await getNoteById(noteId))?.title).toBe("Design sync");

      // The text of the server is not an edit while it is the text of the run.
      serverView(cloud.runs[0]!, "Cloud summary\n");
      expect(service.stateForNote(noteId).view?.edited).toBe(false);
      serverView(cloud.runs[0]!, "Cloud summary, edited\n");
      expect(service.stateForNote(noteId).view?.edited).toBe(true);

      // One automatic run for each recording.
      await service.reconcile(noteId);
      expect(cloud.runs).toHaveLength(1);
      expect(pullNow).toHaveBeenCalledTimes(1);
    });

    it("a text of the server from a run that this device did not ask for counts as edited", async () => {
      addRecording("rec_a", { state: "running" }, "cloud");
      serverView("run-of-another-device", "Cloud summary\n");
      expect(service.stateForNote(noteId).view?.edited).toBe(true);
    });

    it("Regenerate sends the version of the summary that the user sees", async () => {
      addRecording("rec_a", { state: "running" }, "cloud");
      serverView("run-1", "Cloud summary\n");
      database.db
        .insert(syncItemState)
        .values({ ...viewIdentity(), acceptedSyncVersion: 7 })
        .run();
      await service.requestGeneration({ noteId, language: "de" });
      expect(cloud.runs).toHaveLength(1);
      expect(listNoteGenerations(noteId).at(-1)).toMatchObject({
        producer: "cloud",
        trigger: "user",
        language: "de",
        replacesSyncVersion: 7,
      });

      // The edited text that the user agreed to replace changed since.
      await expect(
        service.requestGeneration({
          noteId,
          language: "de",
          replacesRevision: 0,
        }),
      ).rejects.toThrow("changed");
    });

    it("Regenerate stops when the upload brings a text that the user did not see", async () => {
      addRecording("rec_a", { state: "running" }, "cloud");
      serverView("run-1", "Cloud summary\n");
      const { revision } = getNoteView(viewId)!;
      database.db
        .insert(syncOutbox)
        .values({
          ...viewIdentity(),
          desiredPayload: null,
          desiredSequence: 1,
        })
        .run();
      // The delete of this device lost to an edit of another device.
      flushSync = () => {
        database.db.delete(syncOutbox).run();
        serverView("run-1", "Edited on another device\n");
      };
      await expect(
        service.requestGeneration({
          noteId,
          language: "auto",
          replacesRevision: revision,
        }),
      ).rejects.toThrow("changed");
      expect(cloud.runs).toEqual([]);
    });

    it("a run of the user leaves a recording that still uploads to its automatic run", async () => {
      addRecording("rec_a", { state: "running" }, "cloud");
      addRecording("rec_b", { state: "running" }, "cloud");
      uploaded("rec_a");
      await service.reconcile(noteId);
      cloud.finish(cloud.runs[0]!, "Cloud summary\n");

      await service.requestGeneration({ noteId, language: "auto" });
      expect(runs().at(-1)).toMatchObject({ trigger: "user", read: ["rec_a"] });
      cloud.finish(cloud.runs[1]!, "Cloud summary 2\n");

      uploaded("rec_b");
      await service.reconcile(noteId);
      expect(runs().at(-1)).toMatchObject({ trigger: "auto", read: ["rec_b"] });
    });

    it("starts the automatic run of the next recording when a run fails", async () => {
      addRecording("rec_a", { state: "running" }, "cloud");
      addRecording("rec_b", { state: "running" }, "cloud");
      uploaded("rec_a");
      await service.reconcile(noteId);
      // rec_b is sent while the run of rec_a goes on.
      uploaded("rec_b");
      await service.reconcile(noteId);
      expect(cloud.runs).toHaveLength(1);
      cloud.fail(cloud.runs[0]!);
      expect(runs().at(-1)).toMatchObject({
        trigger: "auto",
        state: "queued",
        read: ["rec_b"],
      });
    });

    it("Regenerate during an automatic run starts no automatic run beside it", async () => {
      addRecording("rec_a", { state: "running" }, "cloud");
      addRecording("rec_b", { state: "running" }, "cloud");
      uploaded("rec_a");
      await service.reconcile(noteId);
      uploaded("rec_b");
      await service.reconcile(noteId);
      await service.requestGeneration({ noteId, language: "de" });
      expect(cloud.cancels).toEqual([cloud.runs[0]]);
      expect(
        listNoteGenerations(noteId)
          .filter(({ state }) => state === "queued")
          .map(({ trigger }) => trigger),
      ).toEqual(["user"]);
    });

    it("Regenerate first uploads the edits of the summary", async () => {
      addRecording("rec_a", { state: "running" }, "cloud");
      serverView("run-1", "Cloud summary\n");
      database.db
        .insert(syncOutbox)
        .values({
          ...viewIdentity(),
          desiredPayload: null,
          desiredSequence: 1,
        })
        .run();
      await expect(
        service.requestGeneration({ noteId, language: "auto" }),
      ).rejects.toThrow("not synced");
      expect(cloud.runs).toEqual([]);
    });
  });

  it("starts no automatic run after Delete summary, also for a new recording", async () => {
    await withSummary();
    service.deleteView(noteId);
    expect(service.stateForNote(noteId).view).toBeNull();
    expect(viewBodyChanged).toHaveBeenLastCalledWith(viewId);

    addRecording("rec_b");
    await service.reconcile(noteId);
    expect(local.runs).toHaveLength(1);

    // "Write summary" makes a new one, and then the automatic work goes on.
    await service.requestGeneration({
      noteId,
      language: "auto",
    });
    expect(runs().at(-1)!.read).toEqual(["rec_a", "rec_b"]);
    local.finish(local.runs[1]!, "Summary of both\n");
    addRecording("rec_c");
    await service.reconcile(noteId);
    expect(local.runs).toHaveLength(3);
  });

  it("keeps a request that waits for a transcript, and starts it when the transcript is final", async () => {
    await withSummary();
    addRecording("rec_b", { state: "running" });
    await service.requestGeneration({
      noteId,
      language: "de",
    });
    expect(runs().at(-1)).toEqual({
      trigger: "user",
      state: "waiting_transcript",
      read: [],
    });
    expect(local.runs).toHaveLength(1);
    expect(service.stateForNote(noteId).generation).toMatchObject({
      trigger: "user",
      state: "waiting_transcript",
    });

    // What the event of the transcript store does.
    finishTranscript("rec_b");
    await service.reconcile(noteId);
    expect(runs().at(-1)).toEqual({
      trigger: "user",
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

  it("writes a later recording into the summary by itself, but never over edits", async () => {
    await withSummary();
    addRecording("rec_b");
    await service.reconcile(noteId);
    local.finish(local.runs[1]!, "Summary of both\n");
    expect(viewText()).toBe("Summary of both\n");

    saveNoteViewBody(viewId, "My own text\n");
    addRecording("rec_c");
    await service.reconcile(noteId);
    expect(local.runs).toHaveLength(2);
  });

  it("ends an automatic run when the user edits the summary", async () => {
    await withSummary();
    addRecording("rec_b");
    await service.reconcile(noteId);
    service.viewChanged(noteId);
    expect(local.cancels).toEqual([]);
    saveNoteViewBody(viewId, "My own text\n");
    service.viewChanged(noteId);
    expect(local.cancels).toEqual([local.runs[1]]);
    expect(service.stateForNote(noteId).generation).toBeNull();
  });

  it("leaves edits that the user made just before an automatic run ended", async () => {
    await withSummary();
    addRecording("rec_b");
    await service.reconcile(noteId);
    saveNoteViewBody(viewId, "My own text\n");
    local.finish(local.runs[1]!, "Summary of both\n");
    expect(viewText()).toBe("My own text\n");
    expect(service.stateForNote(noteId)).toMatchObject({
      view: { edited: true },
      generation: null,
      failed: null,
    });
  });

  it("replaces edits with the result of a request that the user confirmed, also after a restart and a new transcript", async () => {
    await withSummary();
    saveNoteViewBody(viewId, "My own text\n");
    await service.requestGeneration({
      noteId,
      language: "auto",
      replacesRevision: service.stateForNote(noteId).view!.revision,
    });
    // The transcript is final only after the run started.
    addRecording("rec_b");
    const restarted = makeService();
    await restarted.reconcile(noteId);
    // As a model writes it; the view gets the form of the editor.
    local.finish(local.runs[0]!, "Summary two\n* one");
    expect(viewText()).toBe("Summary two\n\n- one\n");
    // The new transcript gets a run of its own.
    expect(runs().at(-1)).toEqual({
      trigger: "auto",
      state: "queued",
      read: ["rec_a", "rec_b"],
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
      // The editor is closed while a run goes on that the user asked for.
      trigger: "user",
      partials,
      modelId: "model-a",
      inputs: { transcripts: [{ recordingId: "rec_a", rev: 1 }] },
    });
    expect(local.runs).toEqual([first, retried!.id]);
    expect(service.stateForNote(noteId).failed).toBeNull();
  });
});
