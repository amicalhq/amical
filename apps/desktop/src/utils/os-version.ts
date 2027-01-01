/**
 * macOS version utilities (main process only).
 *
 * The bundled on-device whisper.cpp bindings are built for macOS 15+ only; on
 * older versions the native binding fails to load. These helpers gate local
 * models (speech and language) behind that minimum; the llama.cpp addon is not
 * tested on older versions either.
 *
 * Kept separate from utils/platform.ts because `process.getSystemVersion()` is
 * an Electron main-process API, whereas platform.ts is imported by the renderer.
 */

const MIN_MACOS_MAJOR_FOR_LOCAL = 15;

/**
 * macOS marketing major version (e.g. 15 from "15.1.0", 26 from "26.0.0").
 * Returns null on non-macOS platforms or if the version string can't be parsed.
 */
export function getMacOSMajorVersion(): number | null {
  if (process.platform !== "darwin") return null;
  // getSystemVersion is an Electron main-process API; absent in plain Node
  // (e.g. tests). Fail closed when it can't be read.
  if (typeof process.getSystemVersion !== "function") return null;
  const major = parseInt(process.getSystemVersion().split(".")[0], 10);
  return Number.isNaN(major) ? null : major;
}

/**
 * macOS 27.3 moved apps like ours from the "Accessibility" list to a new one,
 * "System & App Protection Override", where access can cover only some apps.
 */
export function hasProtectionOverrideList(): boolean {
  if (process.platform !== "darwin") return false;
  const [major, minor] = process.getSystemVersion().split(".").map(Number);
  return major > 27 || (major === 27 && minor >= 3);
}

/**
 * Whether local models (speech and language) can run on this machine.
 * macOS < 15 → false. Non-macOS platforms are unaffected → true.
 */
export function isLocalModelSupported(): boolean {
  if (process.platform !== "darwin") return true;
  const major = getMacOSMajorVersion();
  return major !== null && major >= MIN_MACOS_MAJOR_FOR_LOCAL;
}
