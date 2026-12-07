import { buildInstructPrompt, INSTRUCT_PRESET_ID } from './instruct.js';
import { KNOB_VALUES } from './knobs.js';
import { buildLegacyFormattingPrompt } from './legacy.js';
import { APP_TYPE_TO_PRESET, PRESET_TO_LEGACY_APP_TYPE, resolvePresetId } from './presets.js';
import { renderSystemPrompt } from './render.js';
import { resolveTagSet } from './resolve.js';
import type {
  AppType,
  FormattingContext,
  FormattingPrompt,
  PresetId,
  ResolvedSkill,
  SkillsPromptContext,
} from './types.js';

const wrapUserInput = (input: string): string => `<input>${input}</input>`;

const KNOWN_TONES: ReadonlySet<string> = new Set(KNOB_VALUES.tone);

/**
 * Whether any skill requests a *known* tone. An absent, empty, or
 * unrecognized tone value counts as "no tone" — it falls through to the
 * legacy/standard path rather than silently changing the prompt.
 */
function hasActiveTone(skills: readonly ResolvedSkill[]): boolean {
  return skills.some(skill => {
    const tone = skill.args.tone?.[0];
    return tone != null && KNOWN_TONES.has(tone);
  });
}

/**
 * Whether the session runs in instruct (generation) mode. The single source
 * of truth for "is this an instruct session", used by callers as well as the
 * routing below. Matches {@link buildFormattingPromptFromSkills} precedence exactly:
 *
 *  - A `kind: 'custom'` skill is the highest-precedence override (it
 *    short-circuits to a verbatim format prompt), so a session carrying a
 *    custom skill is NOT an instruct session — even if it also carries the
 *    instruct preset. This keeps the mode derivation here consistent with
 *    the prompt's `kind`, so the timeout/budget never diverge from the prompt.
 *  - Otherwise, instruct mode iff any preset skill is the instruct preset.
 *    Checked against the RAW preset id, before preset aliasing, so `instruct`
 *    is never rewritten or swallowed.
 */
export function hasInstructSkill(skills: readonly ResolvedSkill[]): boolean {
  if (skills.some(skill => skill.kind === 'custom')) {
    return false;
  }
  return skills.some(
    skill => skill.kind === 'preset' && skill.presetId === INSTRUCT_PRESET_ID
  );
}

/**
 * Skills-driven entry point. Resolves the skill list to a tag set, then
 * renders the system prompt. Precedence:
 *
 *  1. Any `kind: 'custom'` skill → that skill's `customPrompt` is used
 *     verbatim as the system prompt; preset/knob assembly is skipped.
 *  2. Any `preset: 'instruct'` skill → generation mode via
 *     {@link buildInstructPrompt}; all other presets and tone args are
 *     ignored. Checked on the RAW preset ids, before the alias pass below,
 *     so `instruct` is never swallowed by the unknown-id → `default` fallback.
 *  3. No (known) tone requested AND a single preset that maps to a legacy
 *     `AppType` → reproduce the exact pre-skills prompt via
 *     {@link buildLegacyFormattingPrompt}. This keeps the prompt
 *     byte-for-byte the same for clients that send `formatting=true` and no
 *     skills — the whole point of the no-tone fallback. Stacked presets and new presets (`personal_messages`) skip this.
 *  4. Otherwise → the tag assembly (`resolveTagSet` → `renderSystemPrompt`),
 *     which carries the tone variant when set, or the `standard` cap/punct
 *     variant when not.
 */
export function buildFormattingPromptFromSkills(
  skills: readonly ResolvedSkill[],
  context: SkillsPromptContext
): FormattingPrompt {
  // Custom is highest precedence and beats instruct. Aliasing is a no-op for
  // custom skills (they carry no preset), so this is safe on the raw list.
  const custom = skills.find(
    (s): s is Extract<ResolvedSkill, { kind: 'custom' }> => s.kind === 'custom'
  );
  if (custom) {
    return { systemPrompt: custom.customPrompt, userPrompt: wrapUserInput, kind: 'format' };
  }

  // Instruct mode is checked on the raw preset ids, before aliasing, so the
  // `instruct` id is never rewritten away. Other presets/tone are ignored.
  if (hasInstructSkill(skills)) {
    return buildInstructPrompt(context);
  }

  // Apply product-level preset aliases up front (e.g. ai → default) so every
  // downstream step — tone, legacy routing, tag assembly — sees the effective
  // preset. Custom skills carry no preset and pass through.
  const aliased: readonly ResolvedSkill[] = skills.map(skill =>
    skill.kind === 'preset' ? { ...skill, presetId: resolvePresetId(skill.presetId) } : skill
  );

  const legacyAppType = singlePresetLegacyAppType(aliased);
  if (legacyAppType) {
    return {
      ...buildLegacyFormattingPrompt({
        appType: legacyAppType,
        vocabulary: context.vocabulary,
        beforeText: context.beforeText,
        afterText: context.afterText,
        selfCorrection: context.selfCorrection,
      }),
      kind: 'format',
    };
  }

  const tags = resolveTagSet(aliased);
  return {
    systemPrompt: renderSystemPrompt(tags, context),
    userPrompt: wrapUserInput,
    kind: 'format',
  };
}

/**
 * When the skills array represents a single preset (or no preset at all)
 * AND no known tone is requested, return the legacy `AppType` to reproduce
 * via the frozen legacy prompt. Empty/stacked/tone-bearing inputs return
 * `undefined`, meaning "fall through to the tag assembly."
 */
function singlePresetLegacyAppType(
  aliased: readonly ResolvedSkill[]
): AppType | undefined {
  if (hasActiveTone(aliased)) return undefined;
  const presetSkills = aliased.filter(
    (s): s is Extract<ResolvedSkill, { kind: 'preset' }> => s.kind === 'preset'
  );
  if (presetSkills.length > 1) return undefined;
  // An empty skill list isn't expected here — the formatting toggle gates
  // whether the formatter runs at all, so callers only reach this with a
  // non-empty list — but it still falls back to the default legacy prompt.
  const presetId = (presetSkills[0]?.presetId ?? 'default') as PresetId;
  return PRESET_TO_LEGACY_APP_TYPE[presetId];
}

/**
 * Synthesize the single skill that legacy / per-`AppType` callers fall
 * through to. Carries NO tone — a client that sends no skills has opted
 * into no tone, so the no-tone path reproduces the legacy prompt exactly.
 * A tone only ever applies when a skills-aware client sends one explicitly.
 *
 * Exported so callers can build the same skill for `formatting=true`
 * sessions that send no skills.
 */
export function synthesizeAppTypeSkill(appType: AppType): ResolvedSkill {
  return {
    kind: 'preset',
    presetId: APP_TYPE_TO_PRESET[appType],
    args: {},
  };
}

/**
 * Legacy per-`AppType` entry point. Synthesizes one
 * tone-less preset skill and delegates to
 * {@link buildFormattingPromptFromSkills}, which routes it to the frozen
 * legacy prompt — byte-for-byte today's output.
 */
export function buildFormattingPrompt(context: FormattingContext): FormattingPrompt {
  return buildFormattingPromptFromSkills([synthesizeAppTypeSkill(context.appType)], {
    vocabulary: context.vocabulary,
    beforeText: context.beforeText,
    afterText: context.afterText,
    selfCorrection: context.selfCorrection,
  });
}
