import { app } from "electron";

const DEV_ENDPOINT = "http://localhost:5003";

/**
 * The host of the recording stream and of the recordings routes. Empty in a
 * packaged build without one: then nothing goes to the server.
 */
export const notesEndpoint = (): string =>
  process.env.RECORDINGS_API_ENDPOINT ||
  __BUNDLED_RECORDINGS_API_ENDPOINT ||
  (app.isPackaged ? "" : DEV_ENDPOINT);
