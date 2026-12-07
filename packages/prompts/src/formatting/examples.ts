import type { ExampleTagId } from './types.js';

/**
 * Registry of few-shot example blocks keyed by tag id. Each entry is one
 * `### Title` block (heading + optional `<before_text>`/`<after_text>` +
 * `<input>` + `<output>`).
 *
 * Naming:
 *   - `example:<preset>/<name>`           — preset baseline example (only
 *     included when the `tone` knob is NOT set; rare today, since most
 *     preset behavior is tone-driven and baselines are empty).
 *   - `example:<preset>/tone-<tone>`      — one-shot example per
 *     (preset, tone) pair. The `tone` knob in `knobs.ts` swaps out the
 *     preset baseline examples for this single one when active.
 *   - `example:universal/<name>`          — always appended at the tail of
 *     every prompt (context integration, paragraph splits, etc.).
 *
 * Renderer joins selected entries with `\n\n` (see `render.ts`), so each
 * value MUST NOT include leading or trailing blank lines.
 */
export const EXAMPLE_BLOCKS: Record<ExampleTagId, string> = {
  // ──────────────────────────────────────────────────────────────────────
  // personal_messages — one-shot per tone (formal / casual / very_casual)
  // ──────────────────────────────────────────────────────────────────────
  'example:personal_messages/tone-formal': `### Personal messages, formal tone:
<input>hey are you free for lunch tomorrow lets do twelve if that works for you</input>
<output>Hey, are you free for lunch tomorrow? Let's do 12 if that works for you.</output>`,
  'example:personal_messages/tone-casual': `### Personal messages, casual tone:
<input>hey are you free for lunch tomorrow lets do twelve if that works for you</input>
<output>Hey are you free for lunch tomorrow? Let's do 12 if that works for you</output>`,
  'example:personal_messages/tone-very_casual': `### Personal messages, very-casual tone:
<input>hey are you free for lunch tomorrow lets do twelve if that works for you</input>
<output>hey are you free for lunch tomorrow? let's do 12 if that works for you</output>`,

  // ──────────────────────────────────────────────────────────────────────
  // work_messages — one-shot per tone (formal / casual / excited)
  // ──────────────────────────────────────────────────────────────────────
  'example:work_messages/tone-formal': `### Work messages, formal tone:
<input>hey if youre free lets chat about the great results</input>
<output>Hey, if you're free, let's chat about the great results.</output>`,
  'example:work_messages/tone-casual': `### Work messages, casual tone:
<input>hey if youre free lets chat about the great results</input>
<output>Hey, if you're free let's chat about the great results</output>`,
  'example:work_messages/tone-excited': `### Work messages, excited tone:
<input>hey if youre free lets chat about the great results</input>
<output>Hey, if you're free, let's chat about the great results!</output>`,

  // ──────────────────────────────────────────────────────────────────────
  // email — one-shot per tone (formal / casual / excited)
  // ──────────────────────────────────────────────────────────────────────
  'example:email/tone-formal': `### Email, formal tone:
<input>hi alex it was great talking with you today looking forward to our next chat best mary</input>
<output>Hi Alex,

It was great talking with you today. Looking forward to our next chat.

Best,
Mary</output>`,
  'example:email/tone-casual': `### Email, casual tone:
<input>hi alex it was great talking with you today looking forward to our next chat best mary</input>
<output>Hi Alex, it was great talking with you today. Looking forward to our next chat.

Best,
Mary</output>`,
  'example:email/tone-excited': `### Email, excited tone:
<input>hi alex it was great talking with you today looking forward to our next chat best mary</input>
<output>Hi Alex,

It was great talking with you today. Looking forward to our next chat!

Best,
Mary</output>`,

  // ──────────────────────────────────────────────────────────────────────
  // default (long-form) — one-shot per tone (formal / casual / excited)
  // ──────────────────────────────────────────────────────────────────────
  'example:default/tone-formal': `### Default long-form, formal tone:
<input>so far i am enjoying the new workout routine i am excited for tomorrows workout especially after a full night of rest</input>
<output>So far, I am enjoying the new workout routine.

I am excited for tomorrow's workout, especially after a full night of rest.</output>`,
  'example:default/tone-casual': `### Default long-form, casual tone:
<input>so far i am enjoying the new workout routine i am excited for tomorrows workout especially after a full night of rest</input>
<output>So far I am enjoying the new workout routine.

I am excited for tomorrow's workout especially after a full night of rest.</output>`,
  'example:default/tone-excited': `### Default long-form, excited tone:
<input>so far i am enjoying the new workout routine i am excited for tomorrows workout especially after a full night of rest</input>
<output>So far, I am enjoying the new workout routine.

I am excited for tomorrow's workout, especially after a full night of rest!</output>`,

  // ──────────────────────────────────────────────────────────────────────
  // notes — baseline (no tone variants yet)
  // ──────────────────────────────────────────────────────────────────────
  'example:notes/meeting-action-items': `### Meeting notes with action items:
<input>meeting notes um attendees john sarah mike discussed the roadmap action items sarah to finalize design by friday mike to review budget</input>
<output>Meeting Notes

Attendees: John, Sarah, Mike

Discussed the roadmap.

Action Items:
- Sarah to finalize design by Friday
- Mike to review budget</output>`,
  'example:notes/todo-list': `### Quick to-do list:
<input>todo for today um respond to emails review pull requests update documentation</input>
<output>Todo for Today

- Respond to emails
- Review pull requests
- Update documentation</output>`,

  // ──────────────────────────────────────────────────────────────────────
  // markdown_notes — baseline (no tone variants yet)
  // ──────────────────────────────────────────────────────────────────────
  'example:amical-notes/markdown-structure': `### Markdown structure for multi-point notes:
<input>quick recap we decided to ship friday risks are perf and we need to update docs next steps benchmark and write docs</input>
<output>## Recap

We decided to ship on Friday.

## Risks

- Performance
- Documentation updates

## Next steps

- Benchmark performance
- Update docs</output>`,

  // ──────────────────────────────────────────────────────────────────────
  // universal — always appended at the tail of every prompt
  // ──────────────────────────────────────────────────────────────────────
  'example:universal/grammar-articles': `### Grammar improvement (adding articles):
<input>got it thanks ill take look and get back to you</input>
<output>Got it, thanks! I'll take a look and get back to you.</output>`,
  'example:universal/context-continuity-space': `### Context integration (adding space at start for continuity):
<before_text>Hello team,</before_text>
<input>just wanted to follow up on the meeting</input>
<output> Just wanted to follow up on the meeting.</output>`,
  'example:universal/context-new-sentence': `### Context integration (adding space at start since new sentence):
<before_text>Can we get coffee today?</before_text>
<input>Maybe tomorrow?</input>
<output> Maybe tomorrow?</output>`,
  'example:universal/topic-shift-paragraph': `### Insert a paragraph break at a clear topic shift:
<input>i had a great run this morning went five miles and felt strong on the hills after that i made breakfast and got ready for work</input>
<output>I had a great run this morning. Went five miles and felt strong on the hills.

After that, I made breakfast and got ready for work.</output>`,
  'example:universal/colon-cue-to-bullets': `### Convert enumeration after a colon-signal cue into bullets:
<input>today we'll cover the following topics roadmap hiring budget customer feedback</input>
<output>Today we'll cover the following topics:

- Roadmap
- Hiring
- Budget
- Customer feedback</output>`,
};

/**
 * Examples appended to every prompt, regardless of which skills are
 * resolved. The resolver places these at the tail of the example list so
 * they always render after preset-specific examples.
 */
export const UNIVERSAL_EXAMPLE_TAGS: ExampleTagId[] = [
  'example:universal/grammar-articles',
  'example:universal/context-continuity-space',
  'example:universal/context-new-sentence',
  'example:universal/topic-shift-paragraph',
  'example:universal/colon-cue-to-bullets',
];
