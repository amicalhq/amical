import type {
  GetSystemSettingsStateResult,
  SystemSettingsWindow,
} from "@amical/types";

/** What the guide asks the user to do in System Settings. */
export type PermissionGuideStep =
  | "add"
  | "remove"
  | "pickApp"
  | "override"
  | "confirm"
  | "wrongChoice";

export interface PermissionGuideView {
  step: PermissionGuideStep;
  /** The System Settings window of this step, relative to the guide window. */
  target: Omit<SystemSettingsWindow, "layer">;
  displayWidth: number;
  isRightToLeft: boolean;
  buttons: GetSystemSettingsStateResult["buttons"];
}
