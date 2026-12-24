/**
 * The last line of an answer names the notes that it is from (see the prompt): `Sources: <id>, <id>`.
 * These functions take the line out of the text, and put it back for the model.
 */

const SOURCES_LINE = /(?:^|\n)[ *_`>#-]*Sources:([^\n]*)$/i;

/** The answer without its sources line, and the ids of that line, each one once. */
export function splitAskSources(answer: string): { text: string; ids: string[] } {
  const text = answer.trimEnd();
  const line = SOURCES_LINE.exec(text);
  if (!line) return { text: text.trim(), ids: [] };
  return {
    text: text.slice(0, line.index).trim(),
    ids: [...new Set(line[1]?.match(/[\w-]+/g) ?? [])],
  };
}

/**
 * The text to show while the answer is being written: without a last line that is, or can become, the
 * sources line. A longer answer never takes back text that was shown.
 */
export function hideAskSources(answer: string): string {
  const text = answer.trimEnd();
  const start = text.lastIndexOf('\n') + 1;
  const line = text
    .slice(start)
    .replace(/^[ *_`>#-]+/, '')
    .toLowerCase();
  const isSources = line.startsWith('sources:') || 'sources:'.startsWith(line);
  return (isSources ? text.slice(0, start) : text).trim();
}

/** An answer as the model wrote it. */
export const joinAskSources = (text: string, ids: readonly string[]): string =>
  ids.length > 0 ? `${text}\n\nSources: ${ids.join(', ')}` : text;

/**
 * The text of an answer as the user sees it while the model writes: a paragraph for each model call,
 * without its sources line. `hasText`: an earlier request already showed some text.
 */
export function askAnswerText(hasText = false) {
  // Of the current model call.
  let written = '';
  let shown = 0;
  const show = (visible: string): string => {
    const text = visible.slice(shown);
    if (!text) return '';
    const start = shown === 0 && hasText ? '\n\n' : '';
    shown += text.length;
    hasText = true;
    return start + text;
  };
  return {
    /** Adds what the model wrote, and returns the next piece to show. */
    add: (piece: string): string => show(hideAskSources((written += piece))),
    /** Ends a model call: the last piece to show, its sources, and if it had no text. */
    endCall(): { piece: string; ids: string[]; isEmpty: boolean } {
      const { text, ids } = splitAskSources(written);
      const piece = show(text);
      written = '';
      shown = 0;
      return { piece, ids, isEmpty: !text };
    },
    hasText: () => hasText,
  };
}
