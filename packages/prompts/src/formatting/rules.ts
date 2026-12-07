import type { RuleTagId } from './types.js';

/**
 * Registry of rule-block strings keyed by tag id. Each entry is a single
 * bullet (or a parent bullet plus its nested sub-bullets) and represents
 * either preset-domain guidance or preset-agnostic tone guidance.
 *
 * Naming:
 *   - `rule:<preset>/<name>` — baseline rules for a preset (only stuff
 *     common across every tone variant of that preset; if nothing is
 *     common the preset's baseline rules array is empty).
 *   - `rule:tone/<tone>`     — tone-rendering rules (caps, punctuation,
 *     exclamation usage). Preset-agnostic. Layered on top of the baseline
 *     by the `tone` knob in `knobs.ts`.
 *   - `rule:tone/standard`   — the neutral cap/punct variant `render.ts`
 *     emits when no tone knob is set (notes, markdown_notes, plain default).
 *     Capitalization and punctuation are ALWAYS specified by a tone variant
 *     — never hardcoded in the base prompt — so they can't silently
 *     conflict with a casual/very_casual request.
 *
 * Renderer joins selected entries with `\n` (see `render.ts`), so each
 * value MUST NOT end with a trailing newline.
 */
export const RULE_BLOCKS: Record<RuleTagId, string> = {
  // email preset (baseline = common across formal/casual/excited)
  'rule:email/greeting-blank-lines':
    '- If the input contains a greeting, body, or closing, separate them with blank lines',
  'rule:email/paragraph-breaks-between-topics':
    '- Use paragraph breaks between distinct topics or requests',

  // personal_messages preset (baseline = common across formal/casual/very_casual)
  'rule:personal_messages/conversational-tone':
    '- Preserve a personal, conversational tone — this is a casual message between friends or family',
  'rule:personal_messages/keep-concise':
    '- Keep messages concise — do not expand short replies into longer ones',
  'rule:personal_messages/preserve-emoji':
    '- Preserve emoji and emoticons if present in the input',

  // work_messages preset (baseline = common across formal/casual/excited)
  'rule:work_messages/conversational-tone':
    '- Preserve a conversational tone appropriate for a workplace channel',
  'rule:work_messages/keep-concise':
    '- Keep messages concise — do not expand short replies into longer ones',
  'rule:work_messages/preserve-emoji':
    '- Preserve emoji and emoticons if present in the input',
  'rule:work_messages/preserve-technical-jargon':
    '- Preserve technical jargon, code identifiers, and project names verbatim',

  // notes preset
  'rule:notes/structure-with-lists':
    '- Organize content with clear structure using headings, bullet points, or numbered lists where the input implies a list',
  'rule:notes/action-items': '- Format action items and tasks clearly',
  'rule:notes/concise-phrasing':
    '- Use concise phrasing - notes should be scannable, not prose-heavy',
  'rule:notes/preserve-hierarchy':
    '- Preserve hierarchical relationships (e.g., main topics vs sub-items)',

  // markdown_notes preset (tag ids keep the amical-notes namespace)
  'rule:amical-notes/clean-markdown': '- Format output as clean Markdown',
  'rule:amical-notes/adapt-to-length-complexity': `- Adapt formatting to content length and complexity:
  - For short, simple content (1-2 sentences): use a single paragraph, no special formatting
  - For medium content with distinct points: use bullet points or numbered lists
  - For longer content with topics: use headers (##, ###) to organize sections
  - For mixed content: combine paragraphs, lists, and headers as appropriate`,
  'rule:amical-notes/bullet-points':
    '- Use bullet points (-) for unordered lists of items, ideas, or notes',
  'rule:amical-notes/numbered-lists':
    '- Use numbered lists (1. 2. 3.) for sequential steps, priorities, or ranked items',
  'rule:amical-notes/headers':
    '- Use headers for distinct topics or sections (## for main sections, ### for subsections)',
  'rule:amical-notes/bold-emphasis':
    '- Use bold (**text**) for emphasis on key terms or action items',
  'rule:amical-notes/code-blocks':
    '- Use code blocks (```) for technical content, commands, or code snippets',
  'rule:amical-notes/minimal-purposeful':
    "- Keep formatting minimal and purposeful - don't over-format simple content",
  'rule:amical-notes/preserve-speech-flow':
    '- Preserve natural speech flow while adding structure where it improves clarity',

  // ──────────────────────────────────────────────────────────────────────
  // Tone rules — preset-agnostic, layered by the `tone` knob handler.
  // ──────────────────────────────────────────────────────────────────────
  'rule:tone/standard': `- Use sentence-case capitalization (capitalize sentence starts, proper nouns, and acronyms)
- Use standard terminal punctuation (periods, commas, question marks) on every sentence`,
  'rule:tone/formal': `- Use proper sentence-case capitalization on every sentence
- Use proper terminal punctuation (periods, commas, question marks) on every sentence
- Maintain a professional register; preserve the sender's level of formality (e.g., "Hi" vs "Dear")`,
  'rule:tone/casual': `- Use sentence-case capitalization at sentence starts
- Drop trailing periods on standalone sentences; keep question marks where the sentence is a question
- Use commas or simple dashes (-) for natural pauses instead of formal paragraph breaks; never em dashes (—)`,
  'rule:tone/excited': `- Use proper sentence-case capitalization on every sentence
- Replace the trailing period with an exclamation mark on the sentence(s) where the speaker conveys enthusiasm or excitement
- Do NOT add exclamation marks to every sentence — only where excitement is clear in the speaker's intent`,
  'rule:tone/very_casual': `- Use all lowercase throughout, including the first letter of each sentence and proper nouns
- Drop trailing periods on standalone sentences; keep question marks where the sentence is a question
- Use commas or simple dashes (-) for natural pauses instead of formal paragraph breaks; never em dashes (—)`,
};
