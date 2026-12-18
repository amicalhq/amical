import { Effect } from "effect";
import {
  NoteGenerationSchema,
  type NoteGeneration,
  type NoteGenerationCreateRequest,
} from "@amical/api-contracts/apps/v1";
import { logger } from "../../main/logger";
import { getAmicalClientHeaders, getUserAgent } from "../../utils/http-client";
import type { NoteUploadAuth } from "../note-recording/note-upload";

/** What a request for a summary run gave. */
export type GenerationAnswer =
  /** 200: ready or failed. 202: still running; send the request again. */
  | { kind: "run"; generation: NoteGeneration }
  /** Send the same request again later: network, timeout, 5xx, 429, 401. */
  | { kind: "retry" }
  /** 404: the note is deleted. */
  | { kind: "gone" }
  /** Another 4xx, or an answer that this app cannot read: do not send it again. */
  | { kind: "refused" }
  /** This user is not signed in, or there is no server. Nothing was sent. */
  | { kind: "unavailable" };

// The server holds a request for up to about 85 s.
const REQUEST_TIMEOUT_MS = 100_000;

export interface NotesApiOptions {
  /** The host of the notes routes; empty when there is none. */
  endpoint: () => string;
  auth: NoteUploadAuth;
  /** This user is signed in, also when the token cannot be read now. */
  isSignedIn: (accountId: string | null) => boolean;
}

/** The notes routes of the server that this app calls. */
export class NotesApi {
  constructor(private readonly options: NotesApiOptions) {}

  /** POST /apps/v1/notes/:noteId/generations, as the user `accountId`. */
  async createGeneration(
    accountId: string | null,
    noteId: string,
    request: NoteGenerationCreateRequest,
    signal: AbortSignal,
  ): Promise<GenerationAnswer> {
    const { endpoint, auth, isSignedIn } = this.options;
    const base = endpoint();
    if (!base) return { kind: "unavailable" };
    const token = await Effect.runPromise(auth.token(accountId));
    if (!token) {
      return { kind: isSignedIn(accountId) ? "retry" : "unavailable" };
    }
    const url = new URL(
      `/apps/v1/notes/${encodeURIComponent(noteId)}/generations`,
      base,
    );
    let response: Response;
    try {
      response = await fetch(url, {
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
      const parsed = NoteGenerationSchema.safeParse(body);
      if (parsed.success) return { kind: "run", generation: parsed.data };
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
