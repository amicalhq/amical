import { Effect } from "effect";
import {
  SkillRunSchema,
  type SkillRun,
  type SkillRunRequest,
} from "@amical/api-contracts/apps/v1";
import { logger } from "../../main/logger";
import {
  getAmicalClientHeaders,
  getCoreApiUrl,
  getUserAgent,
} from "../../utils/http-client";
import type { NoteUploadAuth } from "../note-recording/note-upload";

/** What a request for a skill run gave. */
export type SkillRunAnswer =
  /** 200: the run ended. 202: still running; send the request again. */
  | { kind: "run"; run: SkillRun }
  /** Send the same request again later: network, timeout, 5xx, 429, 401. */
  | { kind: "retry" }
  /** 404: the note is deleted. */
  | { kind: "gone" }
  /** Another 4xx, or an answer that this app cannot read: do not send it again. */
  | { kind: "refused" }
  /** This user is not signed in. Nothing was sent. */
  | { kind: "unavailable" };

// The server answers at once; the run goes on after the answer.
const REQUEST_TIMEOUT_MS = 30_000;

export interface SkillsApiOptions {
  auth: NoteUploadAuth;
  /** This user is signed in, also when the token cannot be read now. */
  isSignedIn: (accountId: string | null) => boolean;
}

/** The AI skills that the server runs on a note. */
export class SkillsApi {
  constructor(private readonly options: SkillsApiOptions) {}

  /** POST /apps/v1/skills/:skillId/run, as the user `accountId`. */
  async run({
    accountId,
    skillId,
    request,
    signal,
  }: {
    accountId: string | null;
    skillId: string;
    request: SkillRunRequest;
    signal: AbortSignal;
  }): Promise<SkillRunAnswer> {
    const { auth, isSignedIn } = this.options;
    const { noteId } = request;
    const token = await Effect.runPromise(auth.token(accountId));
    if (!token) {
      return { kind: isSignedIn(accountId) ? "retry" : "unavailable" };
    }
    let response: Response;
    try {
      response = await fetch(getCoreApiUrl(`/apps/v1/skills/${skillId}/run`), {
        method: "POST",
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ]),
        headers: {
          "Content-Type": "application/json",
          "User-Agent": getUserAgent(),
          ...getAmicalClientHeaders(),
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(request),
      });
    } catch (error) {
      if (signal.aborted) throw error;
      logger.noteRecording.warn("Summary request failed", { noteId, error });
      return { kind: "retry" };
    }
    const { status } = response;
    let body: unknown;
    try {
      body = await (status === 200 || status === 202
        ? response.json()
        : response.text());
    } catch (error) {
      // The connection ended in the answer, or the answer is cut off.
      if (signal.aborted) throw error;
      logger.noteRecording.warn("Summary answer is incomplete", {
        noteId,
        status,
        error,
      });
      return { kind: "retry" };
    }
    if (status === 200 || status === 202) {
      const parsed = SkillRunSchema.safeParse(body);
      if (parsed.success) return { kind: "run", run: parsed.data };
      logger.noteRecording.error("Summary answer cannot be read", {
        noteId,
        error: parsed.error,
      });
      return { kind: "refused" };
    }
    const details = { noteId, status, body };
    if (status === 401) {
      await Effect.runPromise(auth.refresh());
      return { kind: "retry" };
    }
    if (status === 404) return { kind: "gone" };
    if (status === 408 || status === 429 || status >= 500) {
      logger.noteRecording.warn("Summary request failed", details);
      return { kind: "retry" };
    }
    logger.noteRecording.error("Summary request refused", details);
    return { kind: "refused" };
  }
}
