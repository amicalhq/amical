import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { joinTranscriptPieces, normalizeTranscriptionBoundaries } from '../boundary-spacing.js';

interface BoundarySpacingCase {
  id: string;
  name: string;
  note?: string;
  beforeText: string | null;
  formatterText: string;
  afterText: string | null;
  expected: string;
}

const cases = JSON.parse(
  readFileSync(new URL('../__fixtures__/boundary-spacing-cases.json', import.meta.url), 'utf8')
) as BoundarySpacingCase[];

describe('normalizeTranscriptionBoundaries', () => {
  it.each(cases)('$name', testCase => {
    expect(
      normalizeTranscriptionBoundaries(
        testCase.formatterText,
        testCase.beforeText,
        testCase.afterText
      )
    ).toBe(testCase.expected);
  });
});

describe('joinTranscriptPieces', () => {
  it.each([
    [
      'keeps a leading space the right piece already has',
      'Hello.',
      ' How are you?',
      'Hello. How are you?',
    ],
    [
      'keeps a trailing space the left piece already has',
      'Hello. ',
      'How are you?',
      'Hello. How are you?',
    ],
    [
      'adds a space between words',
      'Send it before Friday.',
      'Please call me.',
      'Send it before Friday. Please call me.',
    ],
    ['adds a space in Bengali', 'আমি ভালো আছি।', 'তুমি কেমন আছো?', 'আমি ভালো আছি। তুমি কেমন আছো?'],
    [
      'adds no space in Japanese',
      '今日は晴れです。',
      '明日は雨です。',
      '今日は晴れです。明日は雨です。',
    ],
    ['adds no space before punctuation', 'Hello', ', world', 'Hello, world'],
    ['adds nothing to an empty piece', '', 'Hello', 'Hello'],
  ])('%s', (_name, left, right, expected) => {
    expect(joinTranscriptPieces(left, right)).toBe(expected);
  });
});
