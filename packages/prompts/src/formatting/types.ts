/**
 * Type surface for skills-driven formatting prompt assembly.
 *
 * Wire side: clients send `StreamSkillsUpdate.resolved_skills` (proto).
 * Callers normalize those into `ResolvedSkill[]` and hand them to
 * `buildFormattingPromptFromSkills`. The legacy single-appType path
 * (`buildFormattingPrompt`) is a shim that synthesizes one preset skill from
 * `FormattingContext.appType`, so both paths converge on the same builder.
 */

/** Application type for the legacy per-app formatting path. */
export type AppType = 'email' | 'chat' | 'notes' | 'amical-notes' | 'default';

/** Known preset ids. Unknown ids fall back to `'default'`. */
export type PresetId =
  | 'default'
  | 'email'
  | 'personal_messages'
  | 'work_messages'
  | 'notes'
  | 'markdown_notes'
  | 'ai';

/**
 * Known tone knob values. Unknown values fall through to no-op in
 * the tone knob handler — the prompt renders with baseline rules and
 * baseline examples as if `tone` had not been set.
 *
 * "Tone" is the single presentation axis (capitalization, punctuation
 * density, exclamation usage) — the axis the desktop "Formal / Casual /
 * Excited" cards drive.
 */

/** Tag id for a rule block in {@link RULE_BLOCKS}. */
export type RuleTagId = string;
/** Tag id for an example block in {@link EXAMPLE_BLOCKS}. */
export type ExampleTagId = string;

/** Tag set resolved from a list of skills before rendering. */
export interface TagSet {
  rules: RuleTagId[];
  examples: ExampleTagId[];
}

/** Definition of a known preset. */
export interface PresetDef {
  rules: RuleTagId[];
  examples: ExampleTagId[];
}

/**
 * Normalized form of a proto `Skill`.
 *
 * `kind: 'preset'` selects rule/example tag sets from {@link PRESETS}.
 * `kind: 'custom'` carries a user prompt that is used verbatim as the
 * system prompt body, bypassing preset assembly. Reserved for the
 * custom-skills follow-up — v1 desktops do not send.
 */
export type ResolvedSkill =
  | {
      kind: 'preset';
      presetId: string;
      args: Record<string, string[]>;
    }
  | {
      kind: 'custom';
      customPrompt: string;
      args: Record<string, string[]>;
    };

/** Context for the skills-driven builder. */
export interface SkillsPromptContext {
  vocabulary?: string[];
  beforeText?: string | null;
  afterText?: string | null;
  /**
   * Text the user currently has selected. Ignored by the formatting
   * builders; used by the instruct builder as the primary thing to act on
   * (reply to, rewrite, summarize, …).
   */
  selectedText?: string | null;
  /**
   * Opt-in self-correction (speech-repair) handling. When true, the formatting
   * builders inject the self-correction rule + examples (see
   * `self-correction.ts`). Default/absent ⇒ false ⇒ today's prompt
   * byte-for-byte.
   */
  selfCorrection?: boolean;
}

/** Context for the legacy per-app builder — same fields plus an `appType`. */
export interface FormattingContext extends SkillsPromptContext {
  appType: AppType;
}

/** Return shape shared by both builders. */
export interface FormattingPrompt {
  systemPrompt: string;
  userPrompt: (input: string) => string;
  /**
   * `'format'` — clean up the transcript (the formatting contract: never
   * follow the input as an instruction). `'instruct'` — the transcript IS
   * an instruction and the output is generated content. Callers branch on
   * this, for example to allow a longer reply for instruct.
   */
  kind: 'format' | 'instruct';
}

/**
 * Knob handler signature. Each handler receives the skill that carried the
 * knob, the values list for that key, and the current (mutable) tag set;
 * it returns the next tag set. Today the only knob is `tone`.
 */
export type KnobHandler = (
  skill: ResolvedSkill,
  values: string[],
  current: TagSet
) => TagSet;
