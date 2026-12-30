import type { ApiErrorDetails } from "@amical/api-contracts/error";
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
import { pauseSyncSession } from "../../../src/db/sync";
import { CloudResultProducer } from "../../../src/services/meeting-notes/cloud-producer";
import type { SkillRunAnswer } from "../../../src/services/meeting-notes/skills-api";
import { createTestDatabase, type TestDatabase } from "../../helpers/test-db";
import { setTestDatabase } from "../../setup";

const TIMINGS = { runningMs: 5, firstRetryMs: 5, maxRetryMs: 20 };
const RUN_ID = "0b6f7a52-5d0e-4a8e-9a43-5f7c1d1b2a10";

const generation = (
  status: string,
  extra: Partial<{
    body: { format: string; content: string } | null;
    suggestedTitle: string | null;
    error: ApiErrorDetails | null;
    retryAfterMs: number | null;
  }> = {},
) => ({
  kind: "run" as const,
  run: {
    generationId: RUN_ID,
    noteId: "nt_a",
    skillId: "summary",
    language: "auto",
    status,
    retryAfterMs: null,
    error: null,
    body: null,
    suggestedTitle: null,
    ...extra,
  },
});

describe("cloud result producer", () => {
  let database: TestDatabase;
  let answers: SkillRunAnswer[];
  let requests: unknown[];
  const report = vi.fn();
  /** The states of the run at each sync. */
  let synced: string[];

  beforeEach(async () => {
    vi.clearAllMocks();
    pauseSyncSession();
    database = await createTestDatabase();
    setTestDatabase(database.db);
    answers = [];
    requests = [];
    synced = [];
  });
  afterEach(async () => {
    await database.close();
  });

  const syncNow = async () => {
    synced.push(getNoteGeneration(RUN_ID)!.state);
  };
  const producer = () =>
    new CloudResultProducer({
      api: {
        run: async ({ skillId, request }) => {
          requests.push({ skillId, ...request });
          return answers.shift() ?? { kind: "retry" };
        },
      },
      syncNow,
      report,
      timings: TIMINGS,
    });
  const insert = (
    run: Partial<Parameters<typeof insertNoteGeneration>[0]> = {},
  ) =>
    insertNoteGeneration({
      id: RUN_ID,
      noteId: "nt_a",
      viewId: "nt_a.summary",
      accountId: null,
      producer: "cloud",
      trigger: "auto",
      language: "auto",
      inputs: { transcripts: [{ recordingId: "rec_a", rev: 0 }] },
      state: "queued",
      ...run,
    });
  const ended = async (cloud: CloudResultProducer) =>
    vi.waitFor(() => expect(cloud.isRunning(RUN_ID)).toBe(false));

  it("asks again with the same body until the run is ready, and keeps its text and title", async () => {
    insert();
    answers.push(
      { kind: "retry" },
      generation("running"),
      generation("ready", {
        body: { format: "markdown", content: "Summary\n" },
        suggestedTitle: "Design sync",
      }),
    );
    const cloud = producer();
    cloud.run(RUN_ID);
    cloud.run(RUN_ID);
    await ended(cloud);
    expect(requests).toEqual(
      Array(3).fill({
        noteId: "nt_a",
        generationId: RUN_ID,
        skillId: "summary",
        language: "auto",
        recordingId: "rec_a",
      }),
    );
    // The text of the server comes before the run ends.
    expect(synced).toEqual(["running"]);
    expect(getNoteGeneration(RUN_ID)).toMatchObject({
      state: "done",
      resultContent: "Summary\n",
      suggestedTitle: "Design sync",
    });
    expect(report).toHaveBeenLastCalledWith(RUN_ID);
  });

  it("waits as long as the server says before it asks again", async () => {
    insert();
    answers.push(
      generation("running", { retryAfterMs: 80 }),
      generation("empty"),
    );
    const started = Date.now();
    const cloud = producer();
    cloud.run(RUN_ID);
    await ended(cloud);
    expect(requests).toHaveLength(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(75);
  });

  it("a run of the user sends the version that it replaces, and no recording", async () => {
    insert({ trigger: "user", language: "de", replacesSyncVersion: 7 });
    const localizedMessage = { locale: "de", message: "Text für den Nutzer" };
    answers.push(
      generation("failed", {
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "For developers",
          localizedMessage,
        },
      }),
    );
    const cloud = producer();
    cloud.run(RUN_ID);
    await ended(cloud);
    expect(requests).toEqual([
      {
        noteId: "nt_a",
        generationId: RUN_ID,
        skillId: "summary",
        language: "de",
        replacesSyncVersion: 7,
      },
    ]);
    expect(getNoteGeneration(RUN_ID)).toMatchObject({
      state: "failed",
      errorCode: "INTERNAL_SERVER_ERROR",
      errorText: localizedMessage,
    });
  });

  it.each([
    ["a deleted note", { kind: "gone" } as const, "cancelled", null],
    ["a refused request", { kind: "refused" } as const, "failed", "refused"],
    ["recordings without text", generation("empty"), "empty", null],
    // The run goes on at the next sign-in.
    ["no signed-in user", { kind: "unavailable" } as const, "queued", null],
  ])("ends at %s", async (_name, answer, state, errorCode) => {
    insert();
    answers.push(answer);
    const cloud = producer();
    cloud.run(RUN_ID);
    await ended(cloud);
    expect(requests).toHaveLength(1);
    expect(getNoteGeneration(RUN_ID)).toMatchObject({ state, errorCode });
  });

  it("fails the run after an error of the app, so that it does not wait for ever", async () => {
    insert();
    const cloud = new CloudResultProducer({
      api: {
        run: async () => {
          throw new Error("unexpected");
        },
      },
      syncNow,
      report,
      timings: TIMINGS,
    });
    cloud.run(RUN_ID);
    await ended(cloud);
    expect(getNoteGeneration(RUN_ID)?.state).toBe("failed");
  });

  it("cancel stops the requests", async () => {
    insert();
    const cloud = producer();
    cloud.run(RUN_ID);
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(1));
    cloud.cancel(RUN_ID);
    await ended(cloud);
    const { length } = requests;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(requests).toHaveLength(length);
    expect(getNoteGeneration(RUN_ID)?.state).toBe("cancelled");
  });
});
