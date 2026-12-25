import { z } from "zod";

// Request params
export const PasteTextParamsSchema = z.object({
  transcript: z.string(),
  preserveClipboard: z.boolean().optional(),
});
export type PasteTextParams = z.infer<typeof PasteTextParamsSchema>;

// Why a paste was not delivered. Set only when `success` is false.
// - not_read: no app read the clipboard within the wait after the paste keys.
// - send_failed: the paste keys could not be sent.
// - clipboard_failed: the transcript could not be put on the clipboard.
export const PasteFailureReasonSchema = z.enum([
  "not_read",
  "send_failed",
  "clipboard_failed",
]);
export type PasteFailureReason = z.infer<typeof PasteFailureReasonSchema>;

// Response result
export const PasteTextResultSchema = z.object({
  // True only when an app read the transcript from the clipboard. On Linux:
  // true when the paste keys were sent.
  success: z.boolean(),
  message: z.string().optional(), // Optional message for errors or status
  reason: PasteFailureReasonSchema.optional(),
  // Windows only: the foreground window runs at a higher integrity level
  // (for example an app run as administrator). Omitted when unknown.
  targetElevated: z.boolean().optional(),
  // Linux only: false when the helper could not put the transcript on the
  // clipboard. The desktop then writes it with Electron's clipboard.
  clipboardSet: z.boolean().optional(),
});
export type PasteTextResult = z.infer<typeof PasteTextResultSchema>;

// For the Swift and C# models.
export const MacWindowsPasteTextResultSchema = PasteTextResultSchema.omit({
  clipboardSet: true,
});
