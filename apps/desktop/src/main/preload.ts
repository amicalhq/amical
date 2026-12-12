import type { NoteSaveOrigin } from "../notes/types";
// See the Electron documentation for details on how to use preload scripts:
// https://www.electronjs.org/docs/latest/tutorial/process-model#preload-scripts

import { contextBridge, ipcRenderer, IpcRendererEvent } from "electron";
import { exposeElectronTRPC } from "electron-trpc-experimental/preload";
import { audioBridge } from "./preload-audio-bridge";
import type { ElectronAPI } from "../types/electron-api";

interface ShortcutData {
  shortcut: string;
  // you can add more properties if you send more data from main
}

const api: ElectronAPI = {
  // Platform information
  platform: process.platform,

  sendAudioChunk: audioBridge.sendAudioChunk,
  // Switched to invoke/handle for request-response
  onGlobalShortcut: (callback: (data: ShortcutData) => void) => {
    const handler = (_event: IpcRendererEvent, data: ShortcutData) =>
      callback(data);
    ipcRenderer.on("global-shortcut-event", handler);
    // Optional: Return a cleanup function to remove the listener
    return () => {
      ipcRenderer.removeListener("global-shortcut-event", handler);
    };
  },
  onKeyEvent: (callback: (keyEvent: unknown) => void) => {
    const handler = (_event: IpcRendererEvent, keyEvent: unknown) =>
      callback(keyEvent);
    ipcRenderer.on("key-event", handler);
    return () => {
      ipcRenderer.removeListener("key-event", handler);
    };
  },
  onForceStopMediaRecorder: audioBridge.onForceStopMediaRecorder,
  // If you want a way to remove all listeners for this event from renderer:
  // removeAllGlobalShortcutListeners: () => {
  //   ipcRenderer.removeAllListeners('global-shortcut-event');
  // }

  // Model Management API (moved to tRPC)
  // Transcription Database API (moved to tRPC)

  on: (channel: string, callback: (...args: any[]) => void) => {
    const handler = (_event: IpcRendererEvent, ...args: any[]) =>
      callback(...args);
    ipcRenderer.on(channel, handler);
    // Store the handler mapping for proper cleanup
    if (!(window as any).__electronEventHandlers) {
      (window as any).__electronEventHandlers = new Map();
    }
    if (!(window as any).__electronEventHandlers.has(channel)) {
      (window as any).__electronEventHandlers.set(channel, []);
    }
    (window as any).__electronEventHandlers
      .get(channel)
      .push({ original: callback, handler });
  },
  off: (channel: string, callback: (...args: any[]) => void) => {
    if (
      (window as any).__electronEventHandlers &&
      (window as any).__electronEventHandlers.has(channel)
    ) {
      const handlers = (window as any).__electronEventHandlers.get(channel);
      const handlerInfo = handlers.find((h: any) => h.original === callback);
      if (handlerInfo) {
        ipcRenderer.removeListener(channel, handlerInfo.handler);
        const index = handlers.indexOf(handlerInfo);
        handlers.splice(index, 1);
      }
    }
  },

  // Logging API for renderer process - sends to main process via IPC
  log: {
    info: (...args: any[]) =>
      ipcRenderer.invoke("log-message", "info", "renderer", ...args),
    warn: (...args: any[]) =>
      ipcRenderer.invoke("log-message", "warn", "renderer", ...args),
    error: (...args: any[]) =>
      ipcRenderer.invoke("log-message", "error", "renderer", ...args),
    debug: (...args: any[]) =>
      ipcRenderer.invoke("log-message", "debug", "renderer", ...args),
    scope: (name: string) => ({
      info: (...args: any[]) =>
        ipcRenderer.invoke("log-message", "info", name, ...args),
      warn: (...args: any[]) =>
        ipcRenderer.invoke("log-message", "warn", name, ...args),
      error: (...args: any[]) =>
        ipcRenderer.invoke("log-message", "error", name, ...args),
      debug: (...args: any[]) =>
        ipcRenderer.invoke("log-message", "debug", name, ...args),
    }),
  },

  // External link handling.
  // Prefer proxying through main (shell.openExternal) instead of `window.open()` from
  // the renderer, because Chromium can block popups unless the call is made
  // synchronously in direct response to a user gesture (click/keypress).
  openExternal: (url: string) => ipcRenderer.invoke("open-external", url),

  // Synchronous writes are used only after a debounce or during close. When
  // the call returns SQLite has committed; no asynchronous IPC is left behind.
  notes: bodyApi("notes"),
  noteViews: bodyApi("noteViews"),
};

// The body of a note, and the body of a view of a note, have one shape.
function bodyApi(channel: "notes" | "noteViews"): ElectronAPI["notes"] {
  return {
    loadBody: (noteId: string) => {
      const result = ipcRenderer.sendSync(`${channel}:loadBody`, noteId);
      if (result.error) throw new Error(result.error);
      return result.body;
    },
    saveBody: (
      noteId: string,
      markdown: string,
      expectedRemoteVersion?: number | null,
      origin?: NoteSaveOrigin,
    ) =>
      ipcRenderer.sendSync(`${channel}:saveBody`, {
        noteId,
        markdown,
        expectedRemoteVersion,
        origin,
      }),
    onBodyChange: (callback) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        change: Parameters<typeof callback>[0],
      ) => callback(change);
      ipcRenderer.on(`${channel}:bodyChanged`, listener);
      return () =>
        ipcRenderer.removeListener(`${channel}:bodyChanged`, listener);
    },
  };
}

contextBridge.exposeInMainWorld("electronAPI", api);
window.addEventListener("online", () => ipcRenderer.send("settings-sync-wake"));

// Expose tRPC for electron-trpc-experimental
process.once("loaded", async () => {
  exposeElectronTRPC();
});
