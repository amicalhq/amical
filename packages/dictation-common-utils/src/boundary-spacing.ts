// Horizontal whitespace = ASCII space/tab + the visible Unicode `Zs` spaces an
// app or LLM formatter can emit at a boundary: NBSP (U+00A0), ogham (U+1680),
// en/em & friends (U+2000–U+200A), narrow/medium NBSP (U+202F/U+205F) and the
// ideographic space (U+3000). Recognising these — not only ASCII — keeps a
// trailing NBSP in the surrounding context from reading as a real character, and
// a leading NBSP/space from surviving into the transcript.
const HORIZONTAL_WS = ' \\t\\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000';
const TRAILING_NEWLINE_RE = /[\r\n]+$/;
const BOUNDARY_WHITESPACE_RE = new RegExp(`[${HORIZONTAL_WS}\\r\\n]$`);
const STARTS_WITH_BOUNDARY_WHITESPACE_RE = new RegExp(`^[${HORIZONTAL_WS}\\r\\n]`);
// Matches when `before` already ends a line: a newline optionally trailed by
// horizontal whitespace. Used to collapse a transcript's leading newline against
// that break instead of stacking a blank line at the join.
const BEFORE_ENDS_NEWLINE_RE = new RegExp(`[\\r\\n][${HORIZONTAL_WS}]*$`);

// Zero-width and invisible format characters. Some apps (e.g. Google Docs)
// inject these as accessibility placeholders, so the captured before/after
// context can be a lone zero-width space even when the cursor is effectively
// at an empty boundary. They have no visible width and never represent real
// content, so they must not drive a spacing decision.
//   U+00AD soft hyphen, U+061C Arabic letter mark, U+180E Mongolian vowel
//   separator, U+200B-U+200F zero-width space/joiners + LRM/RLM, U+202A-U+202E
//   bidi embeddings/overrides, U+2060-U+206F word joiner/invisible operators/
//   bidi isolates/deprecated format chars, U+FEFF BOM (zero-width no-break space).
const IGNORABLE_FORMAT_CHARS =
  '\\u00AD\\u061C\\u180E\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u206F\\uFEFF';
const IGNORABLE_FORMAT_CHARS_RE = new RegExp(`[${IGNORABLE_FORMAT_CHARS}]`, 'g');

// A transcript must never begin or end with whitespace or invisible junk. The
// edge REs strip a leading/trailing run of horizontal whitespace (ASCII +
// Unicode Zs) AND zero-width format chars in one pass, so e.g. an ASCII space
// hiding a U+200B underneath collapses completely. Anchored to the edge so a
// meaningful invisible mid-transcript (e.g. a ZWJ in an emoji sequence) is kept.
const LEADING_EDGE_RE = new RegExp(`^[${HORIZONTAL_WS}\\r\\n${IGNORABLE_FORMAT_CHARS}]+`);
const TRAILING_EDGE_RE = new RegExp(`[${HORIZONTAL_WS}\\r\\n${IGNORABLE_FORMAT_CHARS}]+$`);

// Keeps only the newline characters of a leading whitespace run, dropping the
// horizontal spaces / zero-width chars that sit before, between, or after them.
const NON_NEWLINE_GLOBAL_RE = /[^\r\n]/g;

export function stripIgnorableFormatChars(text: string): string {
  return text.replace(IGNORABLE_FORMAT_CHARS_RE, '');
}

const ASCII_PUNCTUATION = new Set(
  Array.from('!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~')
);
const OPENING_PUNCTUATION = new Set(Array.from('([{<"\'`“‘¿¡《〈「『【〔（［｛'));

function codePointInRanges(
  codePoint: number,
  ranges: readonly (readonly [number, number])[]
): boolean {
  return ranges.some(([start, end]) => codePoint >= start && codePoint <= end);
}

const NO_SPACE_SCRIPT_RANGES = [
  [0x0e00, 0x0e7f], // Thai
  [0x0e80, 0x0eff], // Lao
  [0x1000, 0x109f], // Myanmar
  [0xaa60, 0xaa7f], // Myanmar Extended-A
  [0xa9e0, 0xa9ff], // Myanmar Extended-B
  [0x1780, 0x17ff], // Khmer
  [0x19e0, 0x19ff], // Khmer symbols
  [0x3000, 0x303f], // CJK punctuation
  [0x3040, 0x309f], // Hiragana
  [0x30a0, 0x30ff], // Katakana
  [0x31f0, 0x31ff], // Katakana phonetic extensions
  [0x3100, 0x312f], // Bopomofo
  [0x31a0, 0x31bf], // Bopomofo Extended
  [0x3400, 0x4dbf], // CJK Extension A
  [0x4e00, 0x9fff], // CJK Unified Ideographs
  [0xf900, 0xfaff], // CJK Compatibility Ideographs
  [0xff00, 0xffef], // Halfwidth and fullwidth forms
  [0x20000, 0x2a6df], // CJK Extension B
  [0x2a700, 0x2b73f], // CJK Extension C
  [0x2b740, 0x2b81f], // CJK Extension D
  [0x2b820, 0x2ceaf], // CJK Extension E/F
  [0x2ceb0, 0x2ebef], // CJK Extension G/H
  [0x2f800, 0x2fa1f], // CJK Compatibility Supplement
  [0x30000, 0x3134f], // CJK Extension G+
] as const;

const PUNCTUATION_SYMBOL_RANGES = [
  [0x05c3, 0x05c3], // Hebrew sof pasuq
  [0x05f3, 0x05f4], // Hebrew geresh and gershayim
  [0x060c, 0x060c], // Arabic comma
  [0x061b, 0x061b], // Arabic semicolon
  [0x061f, 0x061f], // Arabic question mark
  [0x0964, 0x0965], // Devanagari danda and double danda
  [0x2000, 0x206f], // General punctuation
  [0x20a0, 0x20cf], // Currency symbols
  [0x2100, 0x214f], // Letterlike symbols
  [0x2190, 0x22ff], // Arrows and math operators
  [0x2600, 0x27bf], // Misc symbols and dingbats
  [0x2e00, 0x2e7f], // Supplemental punctuation
  [0x1f000, 0x1faff], // Emoji and supplemental symbols
  [0x3000, 0x303f], // CJK punctuation
  [0xfe10, 0xfe1f], // Vertical forms
  [0xfe30, 0xfe4f], // CJK compatibility forms
  [0xff00, 0xff65], // Fullwidth punctuation and halfwidth katakana punctuation
] as const;

// `isBoundaryWhitespace` reuses HORIZONTAL_WS (plus CR/LF) so lastBoundaryChar /
// firstBoundaryChar skip exactly the spaces the boundary regexes recognise.
const SINGLE_BOUNDARY_WS_RE = new RegExp(`^[${HORIZONTAL_WS}\r\n]$`);

export function isBoundaryWhitespace(char: string): boolean {
  return SINGLE_BOUNDARY_WS_RE.test(char);
}

export function firstBoundaryChar(text: string): string | undefined {
  for (let index = 0; index < text.length; ) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) {
      return undefined;
    }

    const char = String.fromCodePoint(codePoint);
    if (!isBoundaryWhitespace(char)) {
      return char;
    }

    index += char.length;
  }

  return undefined;
}

export function previousCodePointChar(
  text: string,
  endIndex: number
): { char: string; start: number } | undefined {
  if (endIndex <= 0) {
    return undefined;
  }

  let start = endIndex - 1;
  const codeUnit = text.charCodeAt(start);
  if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff && start > 0) {
    const previousCodeUnit = text.charCodeAt(start - 1);
    if (previousCodeUnit >= 0xd800 && previousCodeUnit <= 0xdbff) {
      start -= 1;
    }
  }

  return { char: text.slice(start, endIndex), start };
}

function lastBoundaryChar(text: string): string | undefined {
  for (let end = text.length; end > 0; ) {
    const previous = previousCodePointChar(text, end);
    if (!previous) {
      return undefined;
    }

    if (!isBoundaryWhitespace(previous.char)) {
      return previous.char;
    }

    end = previous.start;
  }

  return undefined;
}

function lastContentChar(text: string): string | undefined {
  for (let end = text.length; end > 0; ) {
    const previous = previousCodePointChar(text, end);
    if (!previous) {
      return undefined;
    }

    if (!isBoundaryWhitespace(previous.char) && !isPunctuationOrSymbol(previous.char)) {
      return previous.char;
    }

    end = previous.start;
  }

  return undefined;
}

function isNoSpaceScript(char: string | undefined): boolean {
  if (!char) {
    return false;
  }

  const codePoint = char.codePointAt(0);
  return codePoint !== undefined && codePointInRanges(codePoint, NO_SPACE_SCRIPT_RANGES);
}

function isPunctuationOrSymbol(char: string | undefined): boolean {
  if (!char) {
    return false;
  }

  if (ASCII_PUNCTUATION.has(char)) {
    return true;
  }

  const codePoint = char.codePointAt(0);
  return codePoint !== undefined && codePointInRanges(codePoint, PUNCTUATION_SYMBOL_RANGES);
}

function endsInNoSpaceScript(text: string): boolean {
  // Check both views: the last non-punctuation content char handles "你好。",
  // while the literal boundary char handles no-space fullwidth/CJK marks.
  return isNoSpaceScript(lastContentChar(text)) || isNoSpaceScript(lastBoundaryChar(text));
}

function startsWithNoSpaceScript(text: string): boolean {
  return isNoSpaceScript(firstBoundaryChar(text));
}

function shouldSeparateWithSpace(leftText: string, rightText: string): boolean {
  const leftChar = lastBoundaryChar(leftText);
  const rightChar = firstBoundaryChar(rightText);

  if (!leftChar || !rightChar) {
    return false;
  }

  if (endsInNoSpaceScript(leftText) || startsWithNoSpaceScript(rightText)) {
    return false;
  }

  if (isPunctuationOrSymbol(rightChar) || OPENING_PUNCTUATION.has(leftChar)) {
    return false;
  }

  return true;
}

function shouldDefaultTrailingSpace(text: string): boolean {
  return Boolean(lastBoundaryChar(text)) && !endsInNoSpaceScript(text);
}

// Strip a leading/trailing run of horizontal whitespace (ASCII + Unicode Zs)
// plus any zero-width format chars riding underneath it. Edge-anchored.
function stripLeadingEdge(text: string): string {
  return text.replace(LEADING_EDGE_RE, '');
}

function stripTrailingEdge(text: string): string {
  return text.replace(TRAILING_EDGE_RE, '');
}

/** Splits `text` into its leading edge run, its body and its trailing edge run. */
export function splitEdges(text: string): { leading: string; body: string; trailing: string } {
  const leading = LEADING_EDGE_RE.exec(text)?.[0] ?? '';
  const rest = text.slice(leading.length);
  const trailing = TRAILING_EDGE_RE.exec(rest)?.[0] ?? '';
  return { leading, body: rest.slice(0, rest.length - trailing.length), trailing };
}

export function normalizeTranscriptionBoundaries(
  text: string,
  beforeText: string | null | undefined,
  afterText: string | null | undefined
): string {
  // Empty, or only whitespace / zero-width junk: nothing to place. `trim()` covers
  // spaces (incl. NBSP/ideographic) and newlines but NOT the zero-width format
  // chars, so strip those first. Return empty — never the raw junk.
  if (stripIgnorableFormatChars(text).trim().length === 0) {
    return '';
  }

  // Drop zero-width/invisible format characters so an app-injected placeholder
  // (e.g. Google Docs' lone zero-width space) collapses to an empty boundary
  // rather than reading as real preceding/following content.
  const before =
    beforeText === null || beforeText === undefined
      ? beforeText
      : stripIgnorableFormatChars(beforeText);
  const after =
    afterText === null || afterText === undefined
      ? afterText
      : stripIgnorableFormatChars(afterText);

  // "Known context" = a real, non-empty preceding string. null / undefined / ''
  // are all unknown, where a leading newline is stray Whisper junk to strip;
  // with known context a newline in the leading run is an intentional
  // break (e.g. an email body under a salutation) and is kept.
  const beforeKnown = before !== null && before !== undefined && before !== '';
  const beforeEndsInNewline =
    before !== null && before !== undefined && BEFORE_ENDS_NEWLINE_RE.test(before);

  // Trailing newlines are always stray. The leading whitespace run is always
  // normalized: `body` is the transcript past that run; `leadingNewlines` keeps
  // just the newline(s) it held (the horizontal/zero-width chars around them go).
  let result = text.replace(TRAILING_NEWLINE_RE, '');
  const body = stripLeadingEdge(result);
  const leadingNewlines = result
    .slice(0, result.length - body.length)
    .replace(NON_NEWLINE_GLOBAL_RE, '');

  // Keep the intentional newline(s) with no separator space — unless `before`
  // already ends a line, where we collapse so the join isn't a stacked blank line.
  // Otherwise drop the run, adding one separator space only when a known context
  // ends in a real word (Whisper's stray leading space never survives).
  if (beforeKnown && leadingNewlines.length > 0 && !beforeEndsInNewline) {
    result = leadingNewlines + body;
  } else {
    result = body;
    if (
      beforeKnown &&
      !BOUNDARY_WHITESPACE_RE.test(before) &&
      shouldSeparateWithSpace(before, result)
    ) {
      result = ` ${result}`;
    }
  }

  // Trailing edge mirrors the leading edge. With known following text, add a
  // separator only when `after` doesn't already start with whitespace and the
  // boundary warrants one; with an empty/unknown boundary, fall back to the
  // default trailing space for space-separated scripts.
  result = stripTrailingEdge(result);
  const addTrailingSpace =
    after === null || after === undefined || after === ''
      ? shouldDefaultTrailingSpace(result)
      : !STARTS_WITH_BOUNDARY_WHITESPACE_RE.test(after) &&
        shouldSeparateWithSpace(result, after);
  if (addTrailingSpace) {
    result = `${result} `;
  }

  return result;
}

/**
 * Joins two pieces of one transcript. Adds one space when neither side has
 * whitespace at the join and the text on both sides is written with spaces
 * between words. Whisper starts its text with a space; other ASR models do not.
 */
export function joinTranscriptPieces(left: string, right: string): string {
  const separate =
    !BOUNDARY_WHITESPACE_RE.test(left) &&
    !STARTS_WITH_BOUNDARY_WHITESPACE_RE.test(right) &&
    shouldSeparateWithSpace(left, right);
  return separate ? `${left} ${right}` : `${left}${right}`;
}
