import { UNIVERSAL_EXAMPLE_TAGS } from './examples.js';
import { KNOB_HANDLERS } from './knobs.js';
import { PRESETS } from './presets.js';
import type { PresetId, ResolvedSkill, TagSet } from './types.js';

/** Append items to `target` in order, skipping ones already present. */
export function appendUnique<T>(target: T[], items: readonly T[]): void {
  const seen = new Set(target);
  for (const item of items) {
    if (!seen.has(item)) {
      target.push(item);
      seen.add(item);
    }
  }
}

/**
 * Reduce a list of skills to the ordered tag set the renderer should emit.
 *
 * Order rules:
 *  - Skills are processed in declared order (proto: "applied in declared
 *    order"); preset tags are unioned in.
 *  - For each skill, knob handlers run after the skill's preset tags are
 *    appended, so a knob can append, remove, or reorder.
 *  - Universal example tags are appended at the very end so they always
 *    render after preset-specific examples.
 *
 * Unknown preset ids fall back to {@link PRESETS.default}.
 */
export function resolveTagSet(skills: readonly ResolvedSkill[]): TagSet {
  const tags: TagSet = { rules: [], examples: [] };

  for (const skill of skills) {
    if (skill.kind === 'preset') {
      const preset = PRESETS[skill.presetId as PresetId] ?? PRESETS.default;
      appendUnique(tags.rules, preset.rules);
      appendUnique(tags.examples, preset.examples);
    }
    for (const [key, values] of Object.entries(skill.args)) {
      const handler = KNOB_HANDLERS[key];
      if (handler) {
        const next = handler(skill, values, tags);
        tags.rules = next.rules;
        tags.examples = next.examples;
      }
    }
  }

  appendUnique(tags.examples, UNIVERSAL_EXAMPLE_TAGS);
  return tags;
}
