import { extractFormattedText } from "@amical/dictation-common-utils";
import { logger } from "../../../main/logger";
import type { FormatParams } from "../../core/pipeline-types";

/**
 * The text of a language model's reply. A reply without usable output keeps
 * the original text for formatting. For a Draft that text is only the spoken
 * instruction, so the Draft fails.
 */
export function readReply(
  reply: string,
  { text, prompt }: FormatParams,
  model: string,
): string {
  const extraction = extractFormattedText(reply, text);
  if (extraction.usedFallback) {
    if (prompt.kind === "instruct") {
      throw new Error(`The model wrote no Draft: ${extraction.reason}`);
    }
    logger.pipeline.warn(
      { model, reason: extraction.reason, rawResponseLength: reply.length },
      "Formatting XML extraction failed, returning original text",
    );
  }
  return extraction.text;
}
