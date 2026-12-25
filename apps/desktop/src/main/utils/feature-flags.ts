import { app } from "electron";
import type { RemoteConfigService } from "@/services/remote-config-service";
import { DESKTOP_NOTES_FLAG } from "@/types/remote-config";

/** Note recording, the note window and Ask. Unpackaged builds have them. */
export const isDesktopNotesEnabled = (
  remoteConfigService: Pick<RemoteConfigService, "getConfig">,
): boolean =>
  !app.isPackaged ||
  remoteConfigService.getConfig().flags[DESKTOP_NOTES_FLAG] === true;
