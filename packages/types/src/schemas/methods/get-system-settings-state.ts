import { z } from "zod";

// Schema for getSystemSettingsState RPC method (macOS only)
// Used to show the permission guide next to the System Settings windows

export const GetSystemSettingsStateParamsSchema = z.object({});
export type GetSystemSettingsStateParams = z.infer<
  typeof GetSystemSettingsStateParamsSchema
>;

const SystemSettingsWindowSchema = z.object({
  /** The macOS window level: 0 for normal windows and their sheets */
  layer: z.number().int(),
  /** In points, from the top left corner of the primary display */
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
export type SystemSettingsWindow = z.infer<typeof SystemSettingsWindowSchema>;

export const GetSystemSettingsStateResultSchema = z.object({
  isRunning: z.boolean(),
  isFrontmost: z.boolean(),
  isRightToLeft: z.boolean(),
  /** Access of this app: to some apps or more, and to every app */
  hasPermission: z.boolean(),
  hasFullAccess: z.boolean(),
  /** The windows on the screen, front to back */
  windows: z.array(SystemSettingsWindowSchema),
  /** Button names in the language of System Settings */
  buttons: z.object({
    override: z.string(),
    allow: z.string(),
    ok: z.string(),
    add: z.string(),
    done: z.string(),
  }),
});
export type GetSystemSettingsStateResult = z.infer<
  typeof GetSystemSettingsStateResultSchema
>;
