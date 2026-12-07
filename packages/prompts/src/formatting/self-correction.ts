/**
 * Self-correction (speech-repair) prompt block. OPT-IN: injected only when the
 * caller sets `selfCorrection: true` on the prompt context.
 * Default-off so the legacy golden snapshots stay byte-for-byte identical.
 *
 * Collapses in-utterance self-corrections ("buy me chocolate, no make that dark
 * chocolate" -> "buy me dark chocolate") across languages, while preserving
 * contrast / discourse / additive / emphasis when no clear correction cue was
 * spoken.
 */

/** The rule block, inserted immediately after the top-level task heading. */
export const SELF_CORRECTION_RULE = `## Self-Corrections (Speech Repair)

A self-correction has three parts, emitted as the fields mistaken_text, cue, and replacement:

[mistaken_text: retracted text] -> [cue: correction cue] -> [replacement: final wording]

The correction cue is any phrase meaning "ignore what I just said" - no, I mean, sorry, make that, rather, wait, scratch that, actually, or the equivalent correction cue in any language (match speaker intent, not a fixed word list). Keep only the replacement for the corrected slot; drop mistaken_text and the cue.

Rules:
- Works in every language; output stays in the source language and script.
- Replace at the smallest scope that keeps the sentence coherent - usually the contradicted word or phrase, not the whole clause. Do not drop details the speaker never retracted.
- Collapse chained corrections to the final value.
- Default to NOT correcting. Resolve a self-correction only when ALL hold: (a) an explicit correction cue was actually spoken (no / I mean / make that / sorry / じゃなくて / etc.) - never infer a correction from bare juxtaposition or a restated word alone; (b) the replacement is unambiguous - you can pinpoint exactly which earlier words it overrides; (c) the sentence stays grammatical after the swap. If any condition is uncertain, output verbatim - a missed correction is a minor fix; a wrong deletion destroys the speaker's meaning.
- Before removing anything as a correction, confirm real content is being retracted: there must be words before the replacement that are neither the cue nor a repeat of the replacement. If everything before the replacement is only cue words (including the same cue repeated - "no no no") or filler words, nothing was retracted: leave the entire utterance as spoken. Repeating a cue is not a stronger correction; a run of cues with nothing before them is the speaker rejecting earlier or outside context, not retracting words in this utterance.
- If a word that can act as a correction cue (no, not, wait, make that) is part of the actual message, leave it alone.
- Only reuse words the speaker actually said; never invent connective words.
- Removing a retracted value honors the correction and does not violate the normal "preserve every word" rule.`;

/** Few-shot block, prepended into the `## Examples` section. */
export const SELF_CORRECTION_EXAMPLES = `### Self-correction, object swap:
<input>buy me chocolate, no make that dark chocolate</input>
<output>Buy me dark chocolate.</output>

### Self-correction, time swap:
<input>the call is at 3, sorry 4 pm</input>
<output>The call is at 4 PM.</output>

### Self-correction, chained name swap:
<input>send it to John, no Jane, actually Joan</input>
<output>Send it to Joan.</output>

### Self-correction, surrounding content preserved:
<input>email the vendor today, I mean tomorrow, about the invoice</input>
<output>Email the vendor tomorrow about the invoice.</output>

### Self-correction, Spanish:
<input>quiero un café, mejor un té</input>
<output>Quiero un té.</output>

### Self-correction, Hindi:
<input>मीटिंग कल है, नहीं परसों</input>
<output>मीटिंग परसों है।</output>

### Self-correction, code-mixed (Hindi-English):
<input>report kal bhejni hai, no aaj</input>
<output>Report aaj bhejni hai.</output>

### Self-correction, German:
<input>das Meeting ist am Dienstag, nein, am Mittwoch</input>
<output>Das Meeting ist am Mittwoch.</output>

### Self-correction, Japanese:
<input>明日、じゃなくて明後日でお願いします</input>
<output>明後日でお願いします。</output>

### Self-correction, stranded predicate carried to replacement:
<input>二枚ください、じゃなくて三枚</input>
<output>三枚ください。</output>

### NOT a correction - no is real content:
<input>tell him no, I am not interested</input>
<output>Tell him no, I am not interested.</output>

### NOT a correction - make that is real content:
<input>the deadline slipped - make that clear to the team</input>
<output>The deadline slipped - make that clear to the team.</output>

### NOT a correction - juxtaposed values, no cue:
<input>let's meet Tuesday Wednesday</input>
<output>Let's meet Tuesday Wednesday.</output>

### NOT a correction - bare juxtaposed times, no cue, both kept:
<input>call me at four five</input>
<output>Call me at four five.</output>

### NOT a correction - stacked leading cue, nothing retracted:
<input>no no, just go with the default</input>
<output>No no, just go with the default.</output>

### Filler before a repeated word - remove filler only, keep the run:
<input>um yes yes, send it now</input>
<output>Yes yes, send it now.</output>`;

const TASK_HEADING_ANCHOR = '# Text Formatting Task\n\n';
const EXAMPLES_ANCHOR = '## Examples\n\n';

/**
 * Inject the self-correction rule + examples into an assembled formatting system
 * prompt. Inserts the rule after the task heading and the examples at the top
 * of `## Examples`, the layout the evals validated. Both
 * anchors are present in the legacy and skills/render prompts; a missing anchor is
 * a no-op for that part (defensive).
 */
export function injectSelfCorrection(systemPrompt: string): string {
  let s = systemPrompt;
  if (s.includes(TASK_HEADING_ANCHOR)) {
    s = s.replace(TASK_HEADING_ANCHOR, `${TASK_HEADING_ANCHOR}${SELF_CORRECTION_RULE}\n\n`);
  }
  if (s.includes(EXAMPLES_ANCHOR)) {
    s = s.replace(EXAMPLES_ANCHOR, `${EXAMPLES_ANCHOR}${SELF_CORRECTION_EXAMPLES}\n\n`);
  }
  return s;
}
