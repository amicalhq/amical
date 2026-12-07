// Fitting a transcript into the text around the cursor
export {
  joinTranscriptPieces,
  normalizeTranscriptionBoundaries,
  stripIgnorableFormatChars,
} from './boundary-spacing.js';
export { insertionLanguageOptions, type InsertionLanguageOptions } from './case-presets.js';
export {
  formatForInsertion,
  type FormatForInsertionOptions,
  type InsertionFormatResult,
  type InsertionRule,
  type KeptCapitalReason,
} from './format-for-insertion.js';

// Whisper output
export { hasLanguageMismatch, shouldDropSegment, type WhisperSegment } from './segment-filter.js';

// Formatter output
export { extractFormattedText, hasTextToFormat, type ExtractionResult } from './formatted-text.js';
