type ExtractionFailureReason =
  | 'malformed_tags'
  | 'empty_content'
  | 'whitespace_only'
  | 'prompt_leak';

/** A tag problem in a reply that is still used. */
type TagIssue =
  /** More than one <output> block (the model answered, reasoned, answered again): the last one is used. */
  | 'multiple_blocks'
  /** An input/output tag left at the end, whole or cut off ("</input>", "</", "</outp"): removed. */
  | 'trailing_tag'
  /** An <output> after the last complete block never closes: the complete block is used. */
  | 'unclosed_block';

export interface ExtractionResult {
  text: string;
  usedFallback: boolean;
  reason?: ExtractionFailureReason;
  /** The reply had no <output> opening tag. */
  untagged?: boolean;
  tagIssue?: TagIssue;
}

const OPEN = '<output>';
const CLOSE = '</output>';
const BLOCK = new RegExp(`${OPEN}([\\s\\S]*?)${CLOSE}`, 'g');
/** The tags that wrap the transcript (<input>) and the reply (<output>). */
const WRAPPER_TAGS = ['output', 'input'];
/** Prompt structure that must never reach the user: a wrapper tag, or a self-correction field. */
const PROMPT_LEAK = new RegExp(
  `</?(?:${WRAPPER_TAGS.join('|')})>|\\[(?:mistaken_text|cue|replacement)\\s*:`
);

/**
 * True when the text has a letter or digit. A blank or punctuation-only
 * transcript ("...", "。") has nothing to format: the model answers it with a
 * request for input, which would be pasted as the dictation.
 */
export function hasTextToFormat(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/**
 * Where an input/output tag left at the end of the reply starts, or -1: a closing tag, whole or cut
 * off ("</input>", "</", "</outp"), or an opening tag cut off after three or more letters ("<outp";
 * a whole one is a leak). The reply's own "</output>" is not one, and a "<" with fewer letters stays:
 * it can be part of the text.
 */
function trailingTagAt(reply: string): number {
  const lt = reply.lastIndexOf('<');
  if (lt === -1) return -1;
  const cut = reply.slice(lt + 1).trimEnd();
  if (cut === CLOSE.slice(1)) return -1;
  const closing = cut.startsWith('/') && WRAPPER_TAGS.some(tag => `/${tag}>`.startsWith(cut));
  const opening = cut.length >= 3 && WRAPPER_TAGS.some(tag => tag.startsWith(cut));
  return closing || opening ? lt : -1;
}

/**
 * Extract the formatted text from an LLM response, with a safety fallback.
 * The prompts ask for the reply inside <output>...</output>.
 * - A wrapper tag left at the end of the reply, whole or cut off, is removed; a closing one ends
 *   the answer (a reply cut off inside its closing tag is complete).
 * - The last complete <output> block is used (several blocks: the model answered, reasoned and
 *   answered again). It falls back when an <input> comes between the blocks (the model went on to
 *   write the prompt's examples), and when an <output> never closes and no block is complete. An
 *   unclosed <output> after a complete block is reported (unclosed_block) and the block is used.
 * - A reply without the tag is used whole, up to a closing tag if it has one (the model sometimes
 *   leaves the opening tag out).
 * - Text that still holds a wrapper tag or self-correction field falls back (prompt_leak), as does
 *   empty content.
 */
export function extractFormattedText(response: string, originalText: string): ExtractionResult {
  const fallback = (reason: ExtractionFailureReason): ExtractionResult => ({
    text: originalText,
    usedFallback: true,
    reason,
  });
  let reply = response;
  let tagIssue: TagIssue | undefined;
  const trailing = trailingTagAt(reply);
  if (trailing !== -1) {
    const closing = reply.startsWith('</', trailing);
    reply = reply.slice(0, trailing).trimEnd() + (closing ? CLOSE : '');
    tagIssue = 'trailing_tag';
  }

  const blocks = [...reply.matchAll(BLOCK)];
  const first = blocks[0];
  const last = blocks.at(-1);
  if (!last && reply.includes(OPEN)) return fallback('malformed_tags');
  let text: string;
  let untagged = false;
  if (first && last) {
    text = last[1] ?? '';
    if (blocks.length > 1) {
      if (reply.slice(first.index, last.index).includes('<input>')) return fallback('prompt_leak');
      tagIssue = 'multiple_blocks';
    }
    if (reply.includes(OPEN, last.index + last[0].length)) tagIssue = 'unclosed_block';
  } else {
    const end = reply.lastIndexOf(CLOSE);
    text = end === -1 ? reply : reply.slice(0, end);
    untagged = true;
  }

  if (text.trim() === '') return fallback(text === '' ? 'empty_content' : 'whitespace_only');
  if (PROMPT_LEAK.test(text)) return fallback('prompt_leak');

  const result: ExtractionResult = { text, usedFallback: false };
  if (untagged) result.untagged = true;
  if (tagIssue) result.tagIssue = tagIssue;
  return result;
}
