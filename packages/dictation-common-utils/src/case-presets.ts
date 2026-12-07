import type { FormatForInsertionOptions } from './format-for-insertion.js';

/** The language-dependent arguments of formatForInsertion. */
export type InsertionLanguageOptions = Pick<
  FormatForInsertionOptions,
  'keepCaseTerms' | 'keepAllCapitals' | 'keepAllCapitalsExcept' | 'dropLabelEnd' | 'openEndWords'
>;

/** English words that always keep their capital. "March" and "May" are left
 *  out: they are also verbs. */
const ENGLISH_TERMS = [
  'I',
  'Dr.',
  'Mr.',
  'Mrs.',
  'Ms.',
  'St.',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
  'January',
  'February',
  'April',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** English words that cannot end a sentence: the speaker stopped, so a final
 *  stop after one is wrong ("…the.", "…and."). "of" is left out: it ends
 *  phrasal verbs ("taken care of"). Case-sensitive, so "Plan A." keeps its stop. */
const ENGLISH_OPEN_END_WORDS: ReadonlySet<string> = new Set([
  'the',
  'a',
  'an',
  'my',
  'your',
  'our',
  'their',
  'and',
  'but',
  'or',
]);

/** German words that are never nouns and that continue a sentence:
 *  conjunctions and prepositions. Pronouns stay out ("Sie" is formal "you"). */
const GERMAN_LOWERCASE_WORDS: ReadonlySet<string> = new Set([
  'und',
  'oder',
  'aber',
  'sondern',
  'dass',
  'weil',
  'wenn',
  'ob',
  'obwohl',
  'damit',
  'sodass',
  'für',
  'mit',
  'von',
  'zu',
  'bei',
  'nach',
  'aus',
  'auf',
  'in',
  'an',
  'über',
  'unter',
  'vor',
  'hinter',
  'neben',
  'zwischen',
  'durch',
  'gegen',
  'ohne',
  'um',
  'bis',
  'seit',
]);

/** Never lowercase: every noun has a capital (de, lb), or lowercasing needs
 *  the locale (tr, az: I → ı). */
const KEEP_ALL_CAPITALS = new Set(['de', 'lb', 'tr', 'az']);

/**
 * Arguments for a language code ("en", "de-CH"): the caller's terms (e.g. the
 * user's vocabulary) plus the English words, and the rules that depend on the
 * language. Every language gets the English words, because keeping a capital
 * is never worse than before, and text often holds English words.
 */
export function insertionLanguageOptions(
  language?: string,
  terms: readonly string[] = []
): InsertionLanguageOptions {
  const base = language?.toLowerCase().split(/[-_]/)[0] ?? '';
  return {
    keepCaseTerms: [...terms, ...ENGLISH_TERMS],
    keepAllCapitals: KEEP_ALL_CAPITALS.has(base),
    keepAllCapitalsExcept: base === 'de' ? GERMAN_LOWERCASE_WORDS : undefined,
    dropLabelEnd: base === 'ja',
    openEndWords: base === 'en' ? ENGLISH_OPEN_END_WORDS : undefined,
  };
}
