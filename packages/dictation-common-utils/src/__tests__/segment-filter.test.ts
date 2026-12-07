import { describe, expect, it } from 'vitest';
import { HALLUCINATION_PHRASES } from '../hallucination-phrases.js';
import { hasLanguageMismatch, shouldDropSegment, type WhisperSegment } from '../segment-filter.js';

describe('shouldDropSegment', () => {
  it('uses phrases that are in the hallucination list', () => {
    expect(HALLUCINATION_PHRASES.has('thank you for watching')).toBe(true);
    expect(HALLUCINATION_PHRASES.has('thank you')).toBe(true);
  });

  // Segments with only text + noSpeechProb (as local Whisper gives them): only
  // the known-phrase rule (> 0.4) and the no-speech rule (> 0.8) can fire.
  it.each<[string, WhisperSegment, boolean]>([
    ['known phrase, noSpeechProb 0.5', { text: 'Thank you for watching', noSpeechProb: 0.5 }, true],
    [
      'known phrase, noSpeechProb 0.3',
      { text: 'Thank you for watching', noSpeechProb: 0.3 },
      false,
    ],
    ['speech, noSpeechProb 0.9', { text: 'We met at noon', noSpeechProb: 0.9 }, true],
    ['speech, noSpeechProb 0.7', { text: 'We met at noon', noSpeechProb: 0.7 }, false],
    ['known phrase, no noSpeechProb', { text: 'Thank you' }, false],
  ])('text + noSpeechProb only: %s', (_name, segment, drop) => {
    expect(shouldDropSegment(segment)).toBe(drop);
  });

  it.each<[string, WhisperSegment, boolean]>([
    [
      'a confident long decode is kept despite noSpeechProb 0.9',
      {
        text: 'We met at noon to plan the launch',
        noSpeechProb: 0.9,
        avgLogprob: -0.2,
        compressionRatio: 1.5,
      },
      false,
    ],
    [
      'a known phrase is dropped despite a confident decode',
      {
        text: 'Thank you for watching',
        noSpeechProb: 0.5,
        avgLogprob: -0.2,
        compressionRatio: 1.2,
      },
      true,
    ],
    ['a temperature >= 1 retry is dropped', { text: 'We met at noon', temperature: 1 }, true],
    [
      'noSpeechProb 0.7 with a weak decode is dropped',
      { text: 'We met at noon', noSpeechProb: 0.7, avgLogprob: -1.5 },
      true,
    ],
  ])('with quality fields: %s', (_name, segment, drop) => {
    expect(shouldDropSegment(segment)).toBe(drop);
  });
});

describe('hasLanguageMismatch', () => {
  it('flags non-Latin script in a Latin-language transcript', () => {
    expect(hasLanguageMismatch('こんにちは hello', 'en')).toBe(true);
    expect(hasLanguageMismatch('hello', 'English')).toBe(false);
  });

  it('has no answer for a non-Latin or unknown language', () => {
    expect(hasLanguageMismatch('hello', 'ja')).toBeUndefined();
    expect(hasLanguageMismatch('hello', undefined)).toBeUndefined();
  });
});
