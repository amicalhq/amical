import { HALLUCINATION_PHRASES } from './hallucination-phrases.js';

/** The Whisper segment fields the filter reads. A missing quality field only
 *  turns off the rules that need it. */
export interface WhisperSegment {
  text: string;
  noSpeechProb?: number;
  avgLogprob?: number;
  compressionRatio?: number;
  temperature?: number;
}

/** Lower threshold for known hallucination phrases */
const HALLUCINATION_THRESHOLD = 0.4;

/**
 * Normalizes text for hallucination lookup:
 * - Unicode NFC normalization (composes characters like e + ́ → é)
 * - Lowercase
 * - Trimmed whitespace
 */
function normalizeText(text: string): string {
  return text.normalize('NFC').toLowerCase().trim();
}

/**
 * Checks if text matches a known hallucination phrase
 */
function isKnownHallucination(text: string): boolean {
  return HALLUCINATION_PHRASES.has(normalizeText(text));
}

/**
 * Quality override: when decoding confidence is high, trust the transcription
 * regardless of noSpeechProb or temperature.
 *
 * Whisper can hallucinate short stereotypical phrases with good avgLogprob on
 * silent audio (e.g. "ご視聴ありがとうございました。" at 15 chars, "Thank you." at 10 chars).
 * To avoid this, the override requires text > 20 chars for temp=0 and > 25 chars
 * for temp>=1. In the transcriptions these thresholds were tuned on, all
 * hallucinations with good quality signals were <= 15 chars, while valid speech
 * at 16-20 chars was clean but used as safety margin.
 *
 * For temp=0 (clean decode): avgLogprob > -0.5, compressionRatio < 2.0, text > 20 chars
 * For temp>=1 (retry decode): same thresholds but text > 25 chars
 *   (temp=1 needs higher bar since Whisper was already struggling)
 */
function hasHighQualitySignals(segment: WhisperSegment): boolean {
  const alp = segment.avgLogprob;
  const cr = segment.compressionRatio;
  const temp = segment.temperature ?? 0;
  const textLen = segment.text.trim().length;

  if (alp === undefined || cr === undefined) return false;
  if (alp <= -0.5 || cr >= 2.0) return false;

  // temp=0: require > 20 chars to filter out short hallucinations
  if (temp === 0) return textLen > 20;

  // temp>=1: require > 25 chars (higher bar for retry decodes)
  return textLen > 25;
}

/**
 * Determines if a segment should be dropped based on quality metrics.
 *
 * Priority order:
 * 1. Known hallucination phrase (noSpeechProb > 0.4) → always drop
 * 2. Quality override (avgLogprob > -0.5, compressionRatio < 2.0, text long enough) → always keep
 * 3. temperature >= 1 → drop
 * 4. noSpeechProb > 0.8 → drop
 * 5. noSpeechProb > 0.6 AND avgLogprob < -1.0 → drop
 */
export function shouldDropSegment(segment: WhisperSegment): boolean {
  const nsp = segment.noSpeechProb ?? 0;
  const temp = segment.temperature ?? 0;
  const alp = segment.avgLogprob;

  // Rule 1: Known hallucination phrases — always drop, even with good signals
  if (nsp > HALLUCINATION_THRESHOLD && isKnownHallucination(segment.text)) {
    return true;
  }

  // Rule 2: Quality override — confident decode with enough text means real speech
  if (hasHighQualitySignals(segment)) {
    return false;
  }

  // Rule 3: Whisper escalated to temperature >= 1 (hallucinated output)
  if (temp >= 1) {
    return true;
  }

  // Rule 4: High noSpeechProb
  if (nsp > 0.8) {
    return true;
  }

  // Rule 5: Combined noSpeechProb + avgLogprob
  if (nsp > 0.6 && alp !== undefined && alp < -1.0) {
    return true;
  }

  return false;
}

/**
 * Latin-script languages where we don't expect CJK/Arabic/Cyrillic characters.
 * Accepts ISO 639-1 codes, full English names (as returned by Whisper verbose JSON),
 * and locale tags (e.g. "en-US"). All lookups are lowercased.
 */
const LATIN_LANGUAGES = new Set([
  // ISO codes
  'en',
  'es',
  'fr',
  'de',
  'it',
  'pt',
  'nl',
  'sv',
  'da',
  'no',
  'fi',
  'pl',
  'cs',
  'ro',
  'hu',
  'tr',
  'hr',
  'sk',
  'lt',
  'et',
  'id',
  'ms',
  // Full names (Whisper returns these)
  'english',
  'spanish',
  'french',
  'german',
  'italian',
  'portuguese',
  'dutch',
  'swedish',
  'danish',
  'norwegian',
  'finnish',
  'polish',
  'czech',
  'romanian',
  'hungarian',
  'turkish',
  'croatian',
  'slovak',
  'lithuanian',
  'estonian',
  'indonesian',
  'malay',
]);

/**
 * Normalize a detected language string for set lookup.
 * Handles: "English", "en", "en-US", "EN" → lowercase base form.
 */
function normalizeLanguage(lang: string): string {
  return lang.toLowerCase().split('-')[0]!;
}

/** Regex matching CJK, Arabic, Cyrillic, Thai, Devanagari blocks */
const NON_LATIN_SCRIPT =
  /[\u4E00-\u9FFF\u3040-\u309F\u30A0-\u30FF\uAC00-\uD7AF\u0600-\u06FF\u0400-\u04FF\u0E00-\u0E7F\u0900-\u097F]/;

/**
 * Detect if the transcription text contains characters from a script that
 * doesn't match the detected language (e.g. CJK chars in English text).
 * This is a strong signal of Whisper hallucination.
 */
export function hasLanguageMismatch(text: string, detectedLanguage?: string): boolean | undefined {
  if (!detectedLanguage) return undefined;
  if (!LATIN_LANGUAGES.has(normalizeLanguage(detectedLanguage))) return undefined;
  return NON_LATIN_SCRIPT.test(text);
}
