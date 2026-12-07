import { EXAMPLE_BLOCKS } from './examples.js';
import { RULE_BLOCKS } from './rules.js';
import type { KnobHandler, ResolvedSkill, TagSet } from './types.js';

/**
 * Canonical value space for each known `Skill.args` knob — the single
 * source of truth for what a client may send and what UI surfaces (the
 * prompt preview) should offer. Mirrors the proto `Skill.args` docs.
 *
 * One axis today:
 *   - `tone` — presentation: capitalization, punctuation density,
 *              exclamation usage. The axis the desktop "Formal / Casual /
 *              Excited" cards drive. Implemented (per-preset one-shot
 *              example + `rule:tone/<tone>`).
 *
 * A value listed here only takes effect once a handler in
 * {@link KNOB_HANDLERS} consumes it (and, for tone, a matching
 * `rule:tone/<value>` exists in {@link RULE_BLOCKS}).
 */
export const KNOB_VALUES = {
  tone: ['formal', 'casual', 'excited', 'very_casual'],
} as const satisfies Record<string, readonly string[]>;

/**
 * Per-key handlers for `Skill.args`. Each handler mutates the resolving
 * tag set in response to a knob value. Unknown keys are skipped silently —
 * clients may use the `x-amical.*` and `x-client.*` namespaces for
 * experiments and telemetry passthrough without breaking older servers.
 */
export const KNOB_HANDLERS: Record<string, KnobHandler> = {
  tone: handleTone,
};

/**
 * `tone` knob — layers a tone-rendering rule on top of the preset
 * baseline and replaces the preset's baseline examples with the single
 * `example:<preset>/tone-<tone>` one-shot. Universal example tags are
 * appended later by `resolveTagSet` and still trail.
 *
 * Behavior:
 *   - Tone value is the first entry of `values` (`['formal']` etc.).
 *     Multi-value lists are reserved for future use; only `values[0]`
 *     is consumed today.
 *   - If `rule:tone/<tone>` is registered, append it to `current.rules`
 *     (no-op if it's already there).
 *   - If `example:<preset>/tone-<tone>` is registered, drop every
 *     `example:<preset>/...` baseline entry from `current.examples` and
 *     push the tone one-shot.
 *   - For `kind:'custom'` skills, or when either lookup misses (e.g.
 *     `notes` + any tone today), the example swap is skipped — baseline
 *     examples stand. Tone rule still applies if `rule:tone/<tone>`
 *     exists.
 */
function handleTone(skill: ResolvedSkill, values: string[], current: TagSet): TagSet {
  const tone = values[0];
  if (!tone) {
    return current;
  }

  const toneRuleTag = `rule:tone/${tone}`;
  const nextRules =
    toneRuleTag in RULE_BLOCKS && !current.rules.includes(toneRuleTag)
      ? [...current.rules, toneRuleTag]
      : current.rules;

  // Custom skills have no preset id to scope examples against.
  if (skill.kind !== 'preset') {
    return { rules: nextRules, examples: current.examples };
  }

  const toneExampleTag = `example:${skill.presetId}/tone-${tone}`;
  if (!(toneExampleTag in EXAMPLE_BLOCKS)) {
    // No one-shot defined for this (preset, tone) combo. Keep baseline.
    return { rules: nextRules, examples: current.examples };
  }

  const presetExamplePrefix = `example:${skill.presetId}/`;
  const examplesWithoutPresetBaseline = current.examples.filter(
    tag => !tag.startsWith(presetExamplePrefix)
  );
  return {
    rules: nextRules,
    examples: [...examplesWithoutPresetBaseline, toneExampleTag],
  };
}
