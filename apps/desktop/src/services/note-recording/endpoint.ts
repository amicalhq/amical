import { app } from "electron";

const DEV_ENDPOINT = "http://localhost:5003";

/**
 * The host of the recording stream. Empty in a packaged build without one: then
 * no audio goes to the server.
 */
export const notesEndpoint = (): string =>
  process.env.RECORDINGS_API_ENDPOINT ||
  __BUNDLED_RECORDINGS_API_ENDPOINT ||
  (app.isPackaged ? "" : DEV_ENDPOINT);
