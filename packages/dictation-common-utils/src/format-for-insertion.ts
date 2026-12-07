import {
  firstBoundaryChar,
  isBoundaryWhitespace,
  normalizeTranscriptionBoundaries,
  previousCodePointChar,
  splitEdges,
  stripIgnorableFormatChars,
} from './boundary-spacing.js';

/** An edge rule that changed the text. Spacing changes are not listed. */
export type InsertionRule =
  | 'lowercase_start'
  | 'drop_end_punctuation'
  | 'drop_particle_end'
  | 'drop_label_end'
  | 'drop_open_word_end';

/** Why a transcript that continues a sentence kept its first capital. */
export type KeptCapitalReason = 'selection' | 'term' | 'acronym' | 'mixed_case' | 'context';

export interface FormatForInsertionOptions {
  text: string;
  /** Text before the cursor (or selection). null/undefined = unknown. */
  beforeText?: string | null;
  /** Text after the cursor (or selection). null/undefined = unknown. */
  afterText?: string | null;
  /** The selected text the transcript replaces, if any. */
  selectedText?: string | null;
  /** Terms that keep their capital: the user's vocabulary plus preset words
   *  (insertionLanguageOptions). */
  keepCaseTerms?: readonly string[];
  /** Never lowercase the first letter (insertionLanguageOptions). */
  keepAllCapitals?: boolean;
  /** With keepAllCapitals, words that are lowercased all the same: never nouns
   *  (conjunctions, prepositions), and only after PLAIN_CONTINUATION_RE
   *  (insertionLanguageOptions). Lowercase entries. */
  keepAllCapitalsExcept?: ReadonlySet<string>;
  /** Drop the full stop of a Japanese label, LABEL_END_RE (insertionLanguageOptions). */
  dropLabelEnd?: boolean;
  /** Words that cannot end a sentence: after one of them the final `.` is
   *  dropped (insertionLanguageOptions). Case-sensitive. */
  openEndWords?: ReadonlySet<string>;
}

export interface InsertionFormatResult {
  text: string;
  applied: InsertionRule[];
  /** Set when the transcript continues a sentence but its capital was kept. */
  keptCapital?: KeptCapitalReason;
}

/** Characters on each side of the cursor searched for the first word. */
const CONTEXT_WINDOW = 1000;

/** Marks inside a sentence: the walk-back steps over them to the word before. */
const CONTINUING_MARKS = new Set(Array.from(',;:—–-/(、，；：（'));
/** Closing brackets: transparent only when their opener is earlier on the line. */
const BRACKET_OPENERS = new Map([
  [')', '('],
  [']', '['],
  ['}', '{'],
  ['）', '（'],
  ['」', '「'],
  ['』', '『'],
]);
/** Closing quotes: transparent when they close a word ("wow", `make`). */
const CLOSING_QUOTES = new Set(Array.from('"\'”’»`'));
const SENTENCE_END = '.!?。！？．';
/** Punctuation that, at the start of the text after, joins our text to it. */
const JOINING_PUNCTUATION = new Set(Array.from(`${SENTENCE_END},;:)]}%…、，；：）」』】`));

const END_PUNCTUATION_RE = new RegExp(`[${SENTENCE_END}]+$`, 'u');
/** An ending that keeps its dots: an abbreviation ("U.S.", "e.g.") or an ellipsis. */
const KEPT_DOTS_END_RE = /(?:\p{L}\.\p{L}{1,3}\.|\.\.)$/u;
const FIRST_WORD_RE = /^\p{L}[\p{L}\p{M}\p{N}'’-]*/u;
const LETTER_OR_NUMBER_RE = /[\p{L}\p{N}]/u;
const NEWLINE_RE = /[\r\n]/;
/** Japanese particles that sit inside a sentence. At the end of the text a
 *  one-character particle counts only after a noun (PARTICLE_END_RE), because
 *  "行くの。" can end a sentence. や only lists nouns. */
const PARTICLES = 'がをにへでとはもの';
const KANJI_KANA = '\\p{Script=Han}\\p{Script=Katakana}';
/** A character a Japanese noun can end with: kanji, katakana, the long-vowel
 *  mark, a Latin letter or a digit. */
const NOUN_END = `[${KANJI_KANA}ー\\p{Script=Latin}\\p{Nd}]`;
/** The text after starts with a particle, not with a word that begins with
 *  one ("のメール…" joins; "でも、…" and "もう…" are words). を starts no
 *  word, so it always joins ("をお願いします"). */
const JOINING_PARTICLE_START_RE = new RegExp(
  `^\\s*(?:を|[${PARTICLES}](?!\\p{Script=Hiragana}))`,
  'u'
);
/** After a `?` or `!`, only these at the start of the text after join the
 *  sentence: a clause mark or another `?`/`!` (all in JOINING_PUNCTUATION). */
const JOINS_AFTER_QUESTION = new Set(Array.from(',;:、，；：?!？！'));
const QUESTION_OR_EXCLAMATION_RE = /[?!？！]/u;
/** The text after starts with a URL or a domain: a link or a browser's address
 *  bar, not the rest of the sentence. */
const URL_START_RE =
  /^\s*(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|www\.|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:[/:?#]|\s|$))/iu;
/**
 * A single Japanese clause that stops on a particle ("資料が。", "明日で。",
 * "会議資料の。", "調べても。"): the sentence goes on, so the full stop is
 * wrong. A one-character particle counts only after a kanji, katakana, Latin
 * letter or digit, so "こと。", "ので。", "んで。" and "行くの。" keep theirs.
 * After an earlier sentence end, a closing particle is an afterthought
 * ("…だったから、昔は。").
 */
const PARTICLE_END_RE = new RegExp(
  `^[^${SENTENCE_END}]*(?:${NOUN_END}[${PARTICLES}や]|として|について|にとって|ても|でも)[。．.]$`,
  'u'
);
/**
 * A Japanese label: one clause with no hiragana and no comma, at least one
 * kanji or katakana, and a NOUN_END character before the stop ("請求書番号。",
 * "3月5日納品予定。"). A sentence has hiragana ("議題はAPI。"), so it keeps its
 * stop. Chinese has no hiragana, so the caller enables this for Japanese only
 * (dropLabelEnd).
 */
const LABEL_END_RE = new RegExp(
  `^(?=[^]*[${KANJI_KANA}])[^${SENTENCE_END}\\n\\p{Script=Hiragana}、，,]*${NOUN_END}[。．]$`,
  'u'
);
/** The last word and the final stop ("…build out a."). An ellipsis has no
 *  letter before its last dot, so it does not match. */
const LAST_WORD_STOP_RE = /(?:^|[\s,;:])(\p{L}+)\.$/u;
const INNER_SPACE_RE = /\s/u;
/** The text before ends with a letter, digit, comma or dash: no colon, bracket
 *  or quote, after which a capital can start a quotation or a list item. */
const PLAIN_CONTINUATION_RE = /[\p{L}\p{N},，、—–-]\s*$/u;

function firstLine(text: string): string {
  const end = text.search(NEWLINE_RE);
  return end === -1 ? text : text.slice(0, end);
}

function isCasedLetter(char: string): boolean {
  return char.toLowerCase() !== char.toUpperCase();
}

function openerEarlierOnLine(text: string, index: number, opener: string): boolean {
  const at = text.lastIndexOf(opener, index - 1);
  return at !== -1 && !NEWLINE_RE.test(text.slice(at, index));
}

/**
 * True when the line of `text` that ends at `end` stops in the middle of a
 * sentence: its last letter or digit comes after only marks such as a comma,
 * colon, closing quote or closed bracket. An empty line, a list marker
 * ("- ", "1. ", "1) "), or a line that ends with `.`, `!`, `?` and the like
 * starts a new sentence. Walks back in place, so long text costs only the
 * characters it visits.
 */
function continuesSentence(text: string, end: number): boolean {
  for (let index = end; index > 0; ) {
    const previous = previousCodePointChar(text, index);
    if (!previous || NEWLINE_RE.test(previous.char)) {
      return false;
    }
    const { char, start } = previous;
    index = start;
    if (isBoundaryWhitespace(char) || CONTINUING_MARKS.has(char)) {
      continue;
    }
    if (LETTER_OR_NUMBER_RE.test(char)) {
      return true;
    }
    const opener = BRACKET_OPENERS.get(char);
    if (opener !== undefined && openerEarlierOnLine(text, start, opener)) {
      continue;
    }
    // A quote after a space or a mark such as ':' opens a quotation, so a
    // sentence starts there.
    const beforeQuote = previousCodePointChar(text, start)?.char;
    if (
      CLOSING_QUOTES.has(char) &&
      beforeQuote !== undefined &&
      !isBoundaryWhitespace(beforeQuote) &&
      !CONTINUING_MARKS.has(beforeQuote)
    ) {
      continue;
    }
    return false;
  }
  return false;
}

interface ContinuationContext {
  /** The text before stops mid-sentence (continuesSentence). */
  beforeContinues: boolean;
  /** Our text ends with `?` or `!`. */
  question: boolean;
}

/**
 * True when the text after the insertion point continues our text: its line
 * starts with joining punctuation, a lowercase letter or a Japanese particle
 * (JOINING_PARTICLE_START_RE). A URL or a domain at the start of the line does
 * not continue it. Otherwise a caseless script (CJK, Thai, ...) cannot show a
 * new sentence, so there the text before decides.
 *
 * A question or exclamation continues before JOINS_AFTER_QUESTION, and
 * otherwise only when the text before continues too: then it was said inside a
 * sentence ("He asked where are you and left"). Before a stop or a closing
 * bracket it stays a question.
 */
function continuesIntoAfter(
  after: string,
  { beforeContinues, question }: ContinuationContext
): boolean {
  const line = firstLine(after);
  const first = firstBoundaryChar(line);
  if (first === undefined) {
    return false;
  }
  if (JOINING_PUNCTUATION.has(first)) {
    return !question || JOINS_AFTER_QUESTION.has(first);
  }
  if (question && !beforeContinues) {
    return false;
  }
  if (JOINING_PARTICLE_START_RE.test(line)) {
    return true;
  }
  if (URL_START_RE.test(line)) {
    return false;
  }
  if (isCasedLetter(first)) {
    return first === first.toLowerCase();
  }
  return LETTER_OR_NUMBER_RE.test(first) && beforeContinues;
}

/** True when `word` is written with this capital, mid-sentence, in `context`. */
function capitalizedMidSentenceIn(word: string, context: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'gu');
  for (const match of context.matchAll(pattern)) {
    if (continuesSentence(context, match.index)) {
      return true;
    }
  }
  return false;
}

interface LowercaseStartInput {
  /** The transcript without its edge whitespace. */
  body: string;
  /** Text before the cursor. */
  before: string;
  options: FormatForInsertionOptions;
}

/** keepAllCapitals blocks the lowercase, except for a keepAllCapitalsExcept
 *  word after PLAIN_CONTINUATION_RE. */
function mayLowercaseStart({ body, before, options }: LowercaseStartInput): boolean {
  if (!options.keepAllCapitals) {
    return true;
  }
  const word = FIRST_WORD_RE.exec(body)?.[0].toLowerCase() ?? '';
  return options.keepAllCapitalsExcept?.has(word) === true && PLAIN_CONTINUATION_RE.test(before);
}

interface KeptCapitalInput {
  /** The transcript without its edge whitespace. */
  body: string;
  /** Text before and after the cursor, searched for the first word. */
  context: string;
  selectedText?: string | null;
  keepCaseTerms?: readonly string[];
}

function keptCapitalReason({
  body,
  context,
  selectedText,
  keepCaseTerms = [],
}: KeptCapitalInput): KeptCapitalReason | undefined {
  // The replaced selection started with a capital ("Paris" → "London"). Only
  // its start is read, so a long selection is not copied.
  const selectionStart = selectedText
    ? firstBoundaryChar(stripIgnorableFormatChars(selectedText.slice(0, 100)))
    : undefined;
  if (selectionStart !== undefined && selectionStart !== selectionStart.toLowerCase()) {
    return 'selection';
  }
  const startsWithTerm = keepCaseTerms.some(term => {
    const trimmed = term.trim();
    return (
      trimmed.length > 0 &&
      body.startsWith(trimmed) &&
      !LETTER_OR_NUMBER_RE.test(body.charAt(trimmed.length))
    );
  });
  if (startsWithTerm) {
    return 'term';
  }
  const word = FIRST_WORD_RE.exec(body)?.[0] ?? '';
  const rest = word.slice(1);
  if (word.length > 1 && rest === rest.toUpperCase()) {
    return 'acronym';
  }
  if (rest !== rest.toLowerCase()) {
    return 'mixed_case';
  }
  if (word.length > 1 && capitalizedMidSentenceIn(word, context)) {
    return 'context';
  }
  return undefined;
}

/**
 * Fits a transcript into the text around the cursor: case and end punctuation,
 * then spacing at both edges (normalizeTranscriptionBoundaries).
 *
 * - When the text before stops mid-sentence, the first letter is lowercased,
 *   unless the first word must keep its capital (see KeptCapitalReason). With
 *   keepAllCapitals, only a keepAllCapitalsExcept word is lowercased.
 * - When the text after continues the sentence, the final `.` (or `。`) is
 *   dropped; a final `?` or `!` only before `,`, `;`, `:` or another `?`/`!`,
 *   or inside a sentence. A URL or a domain at the start of the text after
 *   does not continue it.
 * - When a Japanese transcript stops on a particle (PARTICLE_END_RE) or is a
 *   label (LABEL_END_RE, with dropLabelEnd), its final `。` is dropped, with or
 *   without context.
 * - When a transcript of two or more words ends on a word that cannot end a
 *   sentence (openEndWords: "the", "and", ...), its final `.` is dropped.
 *
 * Only the current line on each side counts. With unknown context
 * (null/undefined) the case and the other punctuation stay as they are.
 */
export function formatForInsertion(options: FormatForInsertionOptions): InsertionFormatResult {
  const { leading, body: originalBody, trailing } = splitEdges(options.text);
  let body = originalBody;
  const applied: InsertionRule[] = [];
  let keptCapital: KeptCapitalReason | undefined;

  const before = options.beforeText == null ? null : stripIgnorableFormatChars(options.beforeText);
  const after = options.afterText == null ? null : stripIgnorableFormatChars(options.afterText);
  // A transcript that starts with a newline begins a new line, so a new sentence.
  const beforeContinues =
    before !== null && !NEWLINE_RE.test(leading) && continuesSentence(before, before.length);

  const first = body.charAt(0);
  if (
    beforeContinues &&
    first !== first.toLowerCase() &&
    mayLowercaseStart({ body, before, options })
  ) {
    keptCapital = keptCapitalReason({
      body,
      context: `${before.slice(-CONTEXT_WINDOW)}\n${after?.slice(0, CONTEXT_WINDOW) ?? ''}`,
      selectedText: options.selectedText,
      keepCaseTerms: options.keepCaseTerms,
    });
    if (keptCapital === undefined) {
      body = first.toLowerCase() + body.slice(1);
      applied.push('lowercase_start');
    }
  }

  const withoutEnd = body.replace(END_PUNCTUATION_RE, '');
  if (
    withoutEnd !== body &&
    withoutEnd.length > 0 &&
    !KEPT_DOTS_END_RE.test(body) &&
    after !== null &&
    continuesIntoAfter(after, {
      beforeContinues,
      question: QUESTION_OR_EXCLAMATION_RE.test(body.slice(withoutEnd.length)),
    })
  ) {
    body = withoutEnd;
    applied.push('drop_end_punctuation');
  } else if (PARTICLE_END_RE.test(body)) {
    body = withoutEnd;
    applied.push('drop_particle_end');
  } else if (options.dropLabelEnd && LABEL_END_RE.test(body)) {
    body = withoutEnd;
    applied.push('drop_label_end');
  } else if (
    options.openEndWords?.has(LAST_WORD_STOP_RE.exec(body)?.[1] ?? '') &&
    INNER_SPACE_RE.test(body)
  ) {
    body = withoutEnd;
    applied.push('drop_open_word_end');
  }

  const text = normalizeTranscriptionBoundaries(
    leading + body + trailing,
    options.beforeText,
    options.afterText
  );
  return { text, applied, keptCapital };
}
