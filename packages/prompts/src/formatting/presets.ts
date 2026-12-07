import type { AppType, PresetDef, PresetId } from './types.js';

/**
 * Known preset registry. Each entry enumerates the rule and example
 * tags that compose the preset's prompt contribution.
 *
 * Baselines hold only what's common across every tone variant of the
 * preset. Tone-specific rules and examples live behind the `tone` knob
 * (see `knobs.ts`) — when active, the knob handler appends
 * `rule:tone/<tone>` and swaps the preset's baseline examples for the
 * single `example:<preset>/tone-<tone>` one-shot.
 *
 * Presets without tone screenshots yet (`notes`, `markdown_notes`) keep
 * their full baselines and have no tone examples; the `tone` knob is a
 * no-op for them today.
 */
export const PRESETS: Record<PresetId, PresetDef> = {
  default: {
    rules: [],
    examples: [],
  },
  email: {
    rules: [
      'rule:email/greeting-blank-lines',
      'rule:email/paragraph-breaks-between-topics',
    ],
    examples: [],
  },
  personal_messages: {
    rules: [
      'rule:personal_messages/conversational-tone',
      'rule:personal_messages/keep-concise',
      'rule:personal_messages/preserve-emoji',
    ],
    examples: [],
  },
  work_messages: {
    rules: [
      'rule:work_messages/conversational-tone',
      'rule:work_messages/keep-concise',
      'rule:work_messages/preserve-emoji',
      'rule:work_messages/preserve-technical-jargon',
    ],
    examples: [],
  },
  // AI assistants / coding tools (ChatGPT, Claude, Cursor, Perplexity, …).
  // Distinct from `default` so prompts can target dictation into AI tools.
  // Baseline is empty for now (behaves like default until rules/examples
  // are authored under the `rule:ai/*` / `example:ai/*` namespaces). No
  // legacy AppType maps here, so it's intentionally absent from
  // PRESET_TO_LEGACY_APP_TYPE (like personal_messages).
  ai: {
    rules: [],
    examples: [],
  },
  notes: {
    rules: [
      'rule:notes/structure-with-lists',
      'rule:notes/action-items',
      'rule:notes/concise-phrasing',
      'rule:notes/preserve-hierarchy',
    ],
    examples: ['example:notes/meeting-action-items', 'example:notes/todo-list'],
  },
  // Generic "markdown notes" preset (clean Markdown / headers / bullets /
  // code blocks). Mapped from the legacy `amical-notes` AppType; the rule and
  // example tag ids keep the `amical-notes` namespace (internal, opaque).
  markdown_notes: {
    rules: [
      'rule:amical-notes/clean-markdown',
      'rule:amical-notes/adapt-to-length-complexity',
      'rule:amical-notes/bullet-points',
      'rule:amical-notes/numbered-lists',
      'rule:amical-notes/headers',
      'rule:amical-notes/bold-emphasis',
      'rule:amical-notes/code-blocks',
      'rule:amical-notes/minimal-purposeful',
      'rule:amical-notes/preserve-speech-flow',
    ],
    examples: ['example:amical-notes/markdown-structure'],
  },
};

/**
 * Map from legacy `AppType` to the preset id the shim synthesizes.
 * `chat` lands on `work_messages` — the legacy desktop didn't distinguish
 * between personal and work IM, and `work_messages` is the safer default for
 * mixed contexts (preserves technical jargon, slightly less casual).
 */
export const APP_TYPE_TO_PRESET: Record<AppType, PresetId> = {
  default: 'default',
  email: 'email',
  chat: 'work_messages',
  notes: 'notes',
  'amical-notes': 'markdown_notes',
};

/**
 * Inverse of {@link APP_TYPE_TO_PRESET} — for presets that originate from a
 * legacy `AppType`, maps back to that AppType. The no-tone path uses this to
 * route to the frozen legacy prompt (`legacy.ts`), so clients that send no
 * skills get the same prompt byte-for-byte. Skills-only presets
 * (`personal_messages`, `ai`) are absent — they have no legacy `AppType` and
 * fall through to the tag assembly's standard variant on the no-tone path.
 *
 * Derived from {@link APP_TYPE_TO_PRESET} so the two maps can't drift.
 */
export const PRESET_TO_LEGACY_APP_TYPE: Partial<Record<PresetId, AppType>> =
  Object.fromEntries(
    (Object.entries(APP_TYPE_TO_PRESET) as Array<[AppType, PresetId]>).map(
      ([appType, presetId]) => [presetId, appType]
    )
  );

/**
 * Product-level preset aliases applied at the builder boundary. A preset
 * listed here renders as its target preset — used when a client sends a
 * preset (it's in the foreground-app → preset mapping) that has no prompt of
 * its own.
 *
 * Only `ai` is aliased, to `default` — it has no authored prompt, and the
 * default prompt is the right fit (it carries the
 * "don't follow input as an instruction" / "preserve questions" examples,
 * which matter most when dictating a prompt *into* an AI/coding tool).
 *
 * `notes` and `markdown_notes` are NOT aliased — each keeps its own prompt
 * (`notes` = plain-text structural, safe for Apple Notes; `markdown_notes` =
 * clean Markdown). Remove an entry from this map to give that preset its own
 * prompt; clients keep sending the same id. `resolveTagSet` stays pure tag-math
 * and is unaffected — aliasing happens before it runs.
 */
export const PRESET_ALIAS: Partial<Record<PresetId, PresetId>> = {
  ai: 'default',
};

/** Resolve a preset id through {@link PRESET_ALIAS} (identity if not aliased). */
export function resolvePresetId(presetId: string): string {
  return PRESET_ALIAS[presetId as PresetId] ?? presetId;
}
