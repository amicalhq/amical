import { app } from "electron";

const DEV_ENDPOINT = "http://localhost:5003";

/**
 * The host of the recording stream and of the notes routes. Empty in a
 * packaged build without one: then nothing goes to the server.
 */
export const notesEndpoint = (): string =>
  process.env.NOTES_API_ENDPOINT ||
  __BUNDLED_NOTES_API_ENDPOINT ||
  (app.isPackaged ? "" : DEV_ENDPOINT);
