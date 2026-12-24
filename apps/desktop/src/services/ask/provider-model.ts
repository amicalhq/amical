import {
  ASK_TOOLS,
  askAnswerText,
  askHistory,
  askNotesText,
  askToolOutputTexts,
  buildAskSystemPrompt,
} from "@amical/prompts";
import {
  APICallError,
  isStepCount,
  jsonSchema,
  RetryError,
  streamText,
  tool,
  type LanguageModel,
} from "ai";
import type { AskErrorCode } from "../../types/ask";
import { isContextOverflow } from "../meeting-notes/language-model-client";
import { AskModelError, silenceLimit, type AskModel } from "./ask-model";

/** The last call has no tools, so it must be the answer. */
const MAX_MODEL_CALLS = 8;
/** The model gets all the text. When that is too much, it gives an error. */
const maxChars = Infinity;

/** Any model but Amical Cloud. The app runs the loop. */
export const providerAskModel = ({
  model,
  maxSilenceMs,
}: {
  model: LanguageModel;
  /** Null for a model in the app, which says when it fails. */
  maxSilenceMs: number | null;
}): AskModel =>
  async function* (
    { question, history, notes, timeZone },
    { runTool, signal: userSignal },
  ) {
    const askedAt = new Date().toISOString();
    const notesText = askNotesText(notes, { timeZone, maxChars }).text;
    const { messages } = askHistory(history, { maxChars });
    const tools = Object.fromEntries(
      ASK_TOOLS.map(({ name, description, inputSchema }) => [
        name,
        tool({
          description,
          inputSchema: jsonSchema(inputSchema),
          execute: async (input) => {
            const output = await runTool(name, input);
            return askToolOutputTexts([output], { timeZone, maxChars })
              .texts[0];
          },
        }),
      ]),
    );

    const { signal, heard, stop } = silenceLimit(maxSilenceMs, userSignal);
    const answer = askAnswerText();
    let isCut = false;
    try {
      const { stream } = streamText({
        model,
        messages: [
          ...messages.map(({ role, text }) => ({ role, content: text })),
          { role: "user", content: question },
        ],
        tools,
        stopWhen: isStepCount(MAX_MODEL_CALLS),
        prepareStep: ({ stepNumber }) => {
          const canUseTools = stepNumber < MAX_MODEL_CALLS - 1;
          return {
            instructions: buildAskSystemPrompt({
              notesText,
              askedAt,
              timeZone,
              canUseTools,
            }),
            toolChoice: canUseTools ? "auto" : "none",
          };
        },
        abortSignal: signal,
        // The error also comes as a part of the stream.
        onError: () => {},
      });
      for await (const part of stream) {
        heard();
        let text = "";
        if (part.type === "start-step") text = answer.endCall().piece;
        else if (part.type === "text-delta") text = answer.add(part.text);
        else if (part.type === "finish") isCut = part.finishReason === "length";
        else if (part.type === "error") throw part.error;
        else if (part.type === "abort") throw signal.reason;
        if (text) yield { type: "text", text };
      }
      const { piece, ids, isEmpty } = answer.endCall();
      if (piece) yield { type: "text", text: piece };
      if (isCut) {
        throw new AskModelError(answer.hasText() ? "cut_short" : "too_long");
      }
      if (isEmpty) throw new AskModelError("no_answer");
      yield { type: "done", sources: ids.map((noteId) => ({ noteId })) };
    } catch (error) {
      throw askModelError(error);
    } finally {
      stop();
    }
  };

/** Undefined: no answer at all. */
function errorCodeOfStatus(status: number | undefined): AskErrorCode {
  if (status === undefined || status === 408 || status >= 500) return "network";
  if (status === 401 || status === 403) return "not_allowed";
  // 402: the account at the provider has no credit.
  return status === 402 || status === 429 ? "limit" : "failed";
}

function askModelError(error: unknown): AskModelError {
  if (error instanceof AskModelError) return error;
  const last = RetryError.isInstance(error) ? error.lastError : error;
  const isTooLong = isContextOverflow(Object(last));
  if (!APICallError.isInstance(last)) {
    return new AskModelError(
      isTooLong ? "too_long" : "failed",
      (Object(last) as Error).name,
    );
  }
  const { statusCode: status, message, responseBody, data, cause } = last;
  const { type, code } = Object((Object(data) as { error?: unknown }).error);
  const detail = [status, type, code, (Object(cause) as { code?: string }).code]
    .filter(Boolean)
    .join(" ");
  const askCode = isTooLong ? "too_long" : errorCodeOfStatus(status);
  const noTools = /support[^.]*\btool|\btool choice/i;
  return new AskModelError(
    askCode === "failed" && noTools.test(`${message} ${responseBody}`)
      ? "no_tools"
      : askCode,
    detail,
  );
}
