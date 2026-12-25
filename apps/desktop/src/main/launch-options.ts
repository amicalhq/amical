import { spawn } from "node:child_process";
import { app } from "electron";
import { isLinux } from "../utils/platform";

export const SILENT_START_ARG = "--silent-start";

export function isSilentStart(args: string[] = process.argv): boolean {
  return args.includes(SILENT_START_ARG);
}

// User-requested restarts should open normally, even after a login launch.
function getRelaunchArgs(): string[] {
  return process.argv.slice(1).filter((arg) => arg !== SILENT_START_ARG);
}

// $0 is the process id of this app, "$@" is the command that starts it again.
// Closes the files and sockets that a child inherits from Electron, waits until
// this app has exited (two copies must not use the database), then starts it.
const LINUX_RELAUNCH_SCRIPT = `
for path in /proc/self/fd/*; do
  fd=\${path##*/}
  [ "$fd" -gt 2 ] && exec {fd}>&-
done
while kill -0 "$0" 2>/dev/null; do sleep 0.1; done
exec "$@"
`;

/** Starts the app again after it exits. The caller must then quit the app. */
export function relaunchApp(): void {
  const args = getRelaunchArgs();
  if (!isLinux()) {
    app.relaunch({ args });
    return;
  }
  // Workaround for https://github.com/electron/electron/issues/55528: on Linux,
  // app.relaunch() sets no_new_privs, which breaks the setuid chrome-sandbox. The
  // new app then crashes where user namespaces are blocked (Ubuntu 24.04+).
  // Use app.relaunch() here again when Electron has fixed this.
  spawn(
    "/bin/bash",
    [
      "-c",
      LINUX_RELAUNCH_SCRIPT,
      String(process.pid),
      process.execPath,
      ...args,
    ],
    { detached: true, stdio: "ignore" },
  ).unref();
}
