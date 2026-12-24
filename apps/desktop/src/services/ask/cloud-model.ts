import {
  ASK_LIMITS,
  AskEventSchema,
  type AskHistoryMessage,
  type AskNote,
  type AskRequest,
  type AskRound,
  type AskToolOutput,
} from "@amical/api-contracts/apps/v1";
import {
  ApiErrorResponseSchema,
  type ApiErrorDetails,
} from "@amical/api-contracts/error";
import { parseJsonEventStream, zodSchema } from "ai";
import { Effect } from "effect";
import { getAmicalClientHeaders, getUserAgent } from "../../utils/http-client";
import type { AskError } from "../../types/ask";
import type { NoteUploadAuth } from "../note-recording/note-upload";
import {
  AskModelError,
  silenceLimit,
  type AskAnswerEvent,
  type AskModel,
} from "./ask-model";

/** The server sends a ping when it has nothing else. */
const MAX_SILENCE_MS = 60_000;

const askErrorOf = ({ code, localizedMessage }: ApiErrorDetails): AskError => ({
  code,
  localizedMessage,
});

/** Cuts texts to the size that one request can hold for all of them. */
function textLimit() {
  let left: number = ASK_LIMITS.maxTextLength;
  return (full: string) => {
    const text = full.slice(0, left);
    left -= text.length;
    return text;
  };
}

/** The transcripts are cut first, and the summary last. */
function cutNote(note: AskNote, cut: (text: string) => string): AskNote {
  let truncated = false;
  const take = (full: string) => {
    const text = cut(full);
    truncated ||= text.length < full.length;
    return text;
  };
  const summary = note.summary === null ? null : take(note.summary);
  const typedText = take(note.typedText);
  const transcripts = note.transcripts.map((transcript) => ({
    ...transcript,
    text: take(transcript.text),
  }));
  return { ...note, summary, typedText, transcripts, truncated };
}

function cutOutput(
  output: AskToolOutput,
  cut: (text: string) => string,
): AskToolOutput {
  if ("notes" in output) {
    const notes = output.notes.map((note) => ({
      ...note,
      passage: cut(note.passage),
    }));
    return { ...output, notes };
  }
  return "note" in output && output.note
    ? { note: cutNote(output.note, cut) }
    : output;
}

/** The newest messages that one request can hold. */
function cutHistory(history: AskHistoryMessage[]): AskHistoryMessage[] {
  let left: number = ASK_LIMITS.maxTextLength;
  const last = history.findLastIndex(({ text }) => (left -= text.length) < 0);
  return history.slice(last + 1);
}

/** Amical Cloud, as this user. The server runs the model and its loop. */
export function cloudAskModel({
  endpoint,
  auth,
  accountId,
}: {
  endpoint: string;
  auth: NoteUploadAuth;
  accountId: string;
}): AskModel {
  const send = async (request: AskRequest, signal: AbortSignal) => {
    const token = await Effect.runPromise(auth.token(accountId));
    // Signed in, but the token cannot be renewed now.
    if (!token) throw new AskModelError("network", "no token");
    return fetch(new URL("/apps/v1/ask", endpoint), {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        "User-Agent": getUserAgent(),
        ...getAmicalClientHeaders(),
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(request),
    });
  };

  /** One request. Returns what the app must do before the next one. */
  async function* run(request: AskRequest, userSignal: AbortSignal) {
    const { signal, heard, stop } = silenceLimit(MAX_SILENCE_MS, userSignal);
    try {
      let response = await send(request, signal);
      if (response.status === 401) {
        await Effect.runPromise(auth.refresh());
        response = await send(request, signal);
      }
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => null);
        const { data } = ApiErrorResponseSchema.safeParse(body);
        throw new AskModelError(
          // With no error in it, the answer is not from Ask.
          data ? askErrorOf(data.error) : "network",
          `status ${response.status}`,
        );
      }
      const events = parseJsonEventStream({
        stream: response.body,
        schema: zodSchema(AskEventSchema),
      });
      for await (const event of events) {
        heard();
        // An event of a newer server.
        if (!event.success) continue;
        const { value } = event;
        switch (value.type) {
          case "text":
          case "activity":
            yield value satisfies AskAnswerEvent;
            break;
          case "done":
            yield value satisfies AskAnswerEvent;
            return null;
          case "tool_calls":
            return value;
          case "error":
            throw new AskModelError(askErrorOf(value.error));
        }
      }
    } catch (error) {
      if (error instanceof AskModelError) throw error;
      throw new AskModelError("network", (error as Error).name);
    } finally {
      stop();
    }
    throw new AskModelError("network", "no last event");
  }

  return async function* (question, { runTool, signal }) {
    const cutFocus = textLimit();
    const request = {
      ...question,
      history: cutHistory(question.history),
      notes: question.notes.map((note) => cutNote(note, cutFocus)),
    };
    const cutResult = textLimit();
    const rounds: AskRound[] = [];
    for (;;) {
      const work = yield* run({ ...request, rounds }, signal);
      if (!work) return;
      const results: AskRound["results"] = [];
      for (const { callId, name, input } of work.calls) {
        const output = await runTool(name, input);
        results.push({ callId, output: cutOutput(output, cutResult) });
      }
      rounds.push({ state: work.state, results });
    }
  };
}
