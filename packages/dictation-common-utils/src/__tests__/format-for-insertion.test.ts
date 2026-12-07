import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { insertionLanguageOptions } from '../case-presets.js';
import {
  formatForInsertion,
  type FormatForInsertionOptions,
  type InsertionRule,
  type KeptCapitalReason,
} from '../format-for-insertion.js';

interface InsertionCase extends FormatForInsertionOptions {
  id: string;
  name: string;
  note?: string;
  /** Picks the language options, as a caller does (insertionLanguageOptions). */
  language?: string;
  expected: string;
  applied: InsertionRule[];
  keptCapital?: KeptCapitalReason;
}

const cases = JSON.parse(
  readFileSync(new URL('../__fixtures__/insertion-cases.json', import.meta.url), 'utf8')
) as InsertionCase[];

describe('formatForInsertion', () => {
  it.each(cases)('$name', testCase => {
    const result = formatForInsertion({
      ...testCase,
      ...insertionLanguageOptions(testCase.language, testCase.keepCaseTerms),
    });
    expect(result).toEqual({
      text: testCase.expected,
      applied: testCase.applied,
      keptCapital: testCase.keptCapital,
    });
  });
});

describe('insertionLanguageOptions', () => {
  it('adds the English words for every language; never lowercases de/lb/tr/az', () => {
    expect(insertionLanguageOptions(undefined, ['Amical']).keepCaseTerms).toContain('Amical');
    expect(insertionLanguageOptions('it').keepCaseTerms).toContain('I');
    expect(insertionLanguageOptions('de-CH').keepAllCapitals).toBe(true);
    expect(insertionLanguageOptions('en').keepAllCapitals).toBe(false);
  });
});
