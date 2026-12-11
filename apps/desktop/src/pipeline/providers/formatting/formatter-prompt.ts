import {
  buildFormattingPromptFromSkills,
  type AppType,
  type FormattingPrompt,
  type ResolvedSkill,
} from "@amical/prompts";
import { GetAccessibilityContextResult } from "@amical/types";
import {
  ONBOARDING_WINDOW_TITLE,
  TRY_IT_WINDOW_TITLES,
} from "../../../constants/window-titles";
import { resolveSessionSkills } from "../transcription/skill-resolution";

/**
 * The prompt for a local or own-key language model. It is the prompt that
 * Amical Cloud builds for the same session: the same skills, the same text.
 * A Draft gets the instruct prompt; the selected text is what it acts on.
 */
export async function buildFormatterPrompt(context: {
  isInstruct: boolean;
  vocabulary: string[];
  accessibilityContext: GetAccessibilityContextResult | null;
}): Promise<FormattingPrompt> {
  const skills = await resolveSessionSkills({
    isInstruct: context.isInstruct,
    enableFormatting: true,
    accessibilityContext: context.accessibilityContext,
  });
  return buildFormattingPromptFromSkills(
    skills.flatMap((skill): ResolvedSkill[] =>
      skill.preset
        ? [{ kind: "preset", presetId: skill.preset, args: skill.args ?? {} }]
        : [],
    ),
    {
      vocabulary: context.vocabulary,
      ...cursorText(context.accessibilityContext),
    },
  );
}

/**
 * The text around the cursor that Amical Cloud gets with a session, and the
 * same text for local prompts and insertion. Unknown text is undefined.
 */
export function cursorText(
  accessibilityContext: GetAccessibilityContextResult | null | undefined,
): { beforeText?: string; afterText?: string; selectedText?: string } {
  const selection = accessibilityContext?.context?.textSelection;
  return {
    beforeText: selection?.preSelectionText ?? undefined,
    afterText: selection?.postSelectionText ?? undefined,
    selectedText: selection?.selectedText ?? undefined,
  };
}

// Map bundle identifiers to application types
const BUNDLE_TO_TYPE: Record<string, AppType> = {
  "com.apple.mail": "email",
  "com.microsoft.Outlook": "email",
  "com.readdle.smartemail": "email",
  "com.google.Gmail": "email",
  "com.superhuman.electron": "email",
  MailClient: "email", // eM Client (Windows) — Windows bundleIdentifier is the process name
  "com.tinyspeck.slackmacgap": "chat",
  "com.microsoft.teams": "chat",
  "com.facebook.archon": "chat", // Messenger
  "com.discord.Discord": "chat",
  "com.telegram.desktop": "chat",
  "com.apple.Notes": "notes",
  "com.microsoft.onenote.mac": "notes",
  "com.evernote.Evernote": "notes",
  "notion.id": "notes",
  "com.agiletortoise.Drafts-OSX": "notes",
};

// Browser bundle identifiers
const BROWSER_BUNDLE_IDS = [
  "com.apple.Safari",
  "com.google.Chrome",
  "com.google.Chrome.canary",
  "com.microsoft.edgemac",
  "org.mozilla.firefox",
  "com.brave.Browser",
  "com.operasoftware.Opera",
  "com.vivaldi.Vivaldi",
  "org.chromium.Chromium",
  "company.thebrowser.Browser", // Arc
  "app.zen-browser.zen",
];

// Windows browser process names. On Windows the helper reports the process
// name (no path, no .exe) instead of a bundle id, and it resolves a URL only
// for these browsers. Keep in sync with UrlResolver.AddressBarClassNames in
// the Windows helper.
const WINDOWS_BROWSER_PROCESS_NAMES = [
  "chrome",
  "msedge",
  "brave",
  "opera",
  "vivaldi",
  "chromium",
  "firefox",
  "zen",
];

// URL patterns for web applications (general has no patterns, falls through)
const URL_PATTERNS: Partial<Record<AppType, RegExp[]>> = {
  email: [
    /mail\.google\.com/,
    /outlook\.live\.com/,
    /outlook\.office\.com/,
    /mail\.yahoo\.com/,
    /mail\.proton\.me/,
    /webmail\./,
    /roundcube/,
    /fastmail\.com/,
  ],
  chat: [
    /web\.whatsapp\.com/,
    /discord\.com/,
    /teams\.microsoft\.com/,
    /slack\.com/,
    /web\.telegram\.org/,
    /messenger\.com/,
    /chat\.openai\.com/,
    /claude\.ai/,
    /chat\.google\.com/,
  ],
  notes: [
    /notion\.so/,
    /docs\.google\.com/,
    /onenote\.com/,
    /evernote\.com/,
    /roamresearch\.com/,
    /obsidian\.md/,
    /workflowy\.com/,
    /coda\.io/,
  ],
};

export function detectApplicationType(
  accessibilityContext: GetAccessibilityContextResult | null | undefined,
): AppType {
  if (!accessibilityContext?.context?.application?.bundleIdentifier) {
    return "default";
  }

  const bundleId = accessibilityContext.context.application.bundleIdentifier;

  // Amical's own app: align to the cloud prompt format but preserve appType value.
  // The onboarding try-it sheets emulate an email and a notes app — their
  // window titles (constants we control end-to-end) declare which, so the
  // demo formats like the surface it depicts instead of as Markdown notes.
  // The rest of the setup wizard is a generic surface. On Windows the helper
  // reports the process name (no path, no .exe) instead of a bundle id, so our
  // own app is "Amical"; dev runs are "electron" and fall through to "default".
  const isOwnApp =
    bundleId === "ai.amical.desktop" || bundleId.toLowerCase() === "amical";
  if (isOwnApp) {
    const title = accessibilityContext.context?.windowInfo?.title ?? "";
    if (title === TRY_IT_WINDOW_TITLES.email) return "email";
    if (title === TRY_IT_WINDOW_TITLES.notes) return "notes";
    if (title.startsWith(ONBOARDING_WINDOW_TITLE)) return "default";
    return "amical-notes";
  }

  // Check if it's a browser
  const isBrowser =
    WINDOWS_BROWSER_PROCESS_NAMES.includes(bundleId.toLowerCase()) ||
    BROWSER_BUNDLE_IDS.some((browserId) => bundleId.includes(browserId));

  if (isBrowser && accessibilityContext.context?.windowInfo?.url) {
    // Try to detect type from URL
    const url = accessibilityContext.context.windowInfo.url.toLowerCase();

    for (const [type, patterns] of Object.entries(URL_PATTERNS) as [
      AppType,
      RegExp[],
    ][]) {
      if (patterns?.some((pattern) => pattern.test(url))) {
        return type;
      }
    }
  }

  // Check for exact match in native apps
  if (BUNDLE_TO_TYPE[bundleId]) {
    return BUNDLE_TO_TYPE[bundleId];
  }

  // Check for partial matches. Only the forward direction (the foreground id
  // contains the key) is safe: it catches macOS bundle-id variants such as
  // com.readdle.smartemail-Mac. The reverse direction would let a short Windows
  // process name (e.g. "electron") spuriously match inside a longer bundle id
  // (e.g. com.superhuman.electron), so it is intentionally omitted.
  for (const [key, type] of Object.entries(BUNDLE_TO_TYPE) as [
    string,
    AppType,
  ][]) {
    if (bundleId.includes(key)) {
      return type;
    }
  }

  // Default to default
  return "default";
}
