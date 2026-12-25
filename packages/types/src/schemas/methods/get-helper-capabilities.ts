import { z } from "zod";

// =============================================================================
// getHelperCapabilities - what the Linux helper can do in this session
// =============================================================================
// Only the Linux helper implements this method. The desktop calls it first
// after every "ready" on Linux and drives shortcuts, paste and onboarding from
// the answer. The macOS and Windows helpers have a fixed feature set and never
// receive it.
// =============================================================================

export const GetHelperCapabilitiesParamsSchema = z.object({
  /** Desktop-file id. The helper registers it with the portal host registry before any portal call. */
  appId: z.string().optional(),
});
export type GetHelperCapabilitiesParams = z.infer<
  typeof GetHelperCapabilitiesParamsSchema
>;

/**
 * per-key: keyDown/keyUp events, like macOS and Windows.
 * chord:   shortcutActivated/shortcutDeactivated events for bound shortcuts only.
 * none:    no shortcut input. The widget starts and stops dictation.
 */
export const KeyInputModeSchema = z.enum(["per-key", "chord", "none"]);
export type KeyInputMode = z.infer<typeof KeyInputModeSchema>;

/**
 * Chord shapes for which the backend reports a reliable release:
 * any:                 every shape (per-key backends).
 * unmodified-key-only: a chord without modifiers. The release is lost when a modifier is lifted first.
 * modifier-plus-key:   a modifier chord. The release also comes on any key-up.
 * tap-only:            no reliable release. Hold bindings run as tap-toggle.
 */
export const HoldSupportSchema = z.enum([
  "any",
  "unmodified-key-only",
  "modifier-plus-key",
  "tap-only",
]);
export type HoldSupport = z.infer<typeof HoldSupportSchema>;

export const GetHelperCapabilitiesResultSchema = z.object({
  keyInputMode: KeyInputModeSchema,
  /** "any" for per-key backends; "tap-only" when keyInputMode is "none". */
  holdSupport: HoldSupportSchema,
  injectionAvailable: z.boolean(),
  /** State of the user consent that the injection backend needs. */
  injectionConsent: z.enum(["granted", "required", "denied", "none"]),
  sessionType: z.enum(["x11", "wayland", "unknown"]),
  /** XDG_CURRENT_DESKTOP as the helper read it. */
  desktop: z.string().nullable().default(null),
});
export type GetHelperCapabilitiesResult = z.infer<
  typeof GetHelperCapabilitiesResultSchema
>;
