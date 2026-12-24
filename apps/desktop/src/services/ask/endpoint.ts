import { app } from "electron";

const DEV_ENDPOINT = "http://localhost:5003";

/** The host of Ask. Empty in a packaged build without one. */
export const askEndpoint = (): string =>
  process.env.ASK_API_ENDPOINT ||
  __BUNDLED_ASK_API_ENDPOINT ||
  (app.isPackaged ? "" : DEV_ENDPOINT);
