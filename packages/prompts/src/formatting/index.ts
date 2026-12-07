/**
 * Public surface for the formatting prompt builders.
 *
 * - `buildFormattingPrompt` is the legacy per-`AppType` entry point.
 * - `buildFormattingPromptFromSkills` is the skills-driven entry point,
 *   used when the client sent skills (`StreamSkillsUpdate`) for the session.
 *
 * Both converge on the same renderer/template, so output formatting and
 * eval-baseline behavior stay consistent.
 */

export {
  buildFormattingPrompt,
  buildFormattingPromptFromSkills,
  hasInstructSkill,
  synthesizeAppTypeSkill,
} from './builder.js';
// `buildInstructPrompt` / `INSTRUCT_PRESET_ID` are intentionally NOT re-exported:
// callers go through `buildFormattingPromptFromSkills` (which applies custom>instruct
// precedence and pre-aliasing) and branch on the returned `kind`. `hasInstructSkill`
// is the public predicate for "is this an instruct session".
export { APP_TYPE_TO_PRESET, PRESETS, PRESET_ALIAS } from './presets.js';
export { KNOB_VALUES } from './knobs.js';
export { buildContextInstruction, buildContextSection, buildVocabInstruction } from './render.js';
export type {
  AppType,
  FormattingContext,
  FormattingPrompt,
  PresetDef,
  PresetId,
  ResolvedSkill,
  SkillsPromptContext,
  TagSet,
} from './types.js';
