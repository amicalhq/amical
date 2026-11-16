import { keycodeToDisplay, sortKeycodesForDisplay } from "@/utils/keycode-map";
import { isMacOS } from "@/utils/platform";
import { cn } from "@/lib/utils";

// Mac keycaps print words in lowercase, but letters and function keys (F5) in
// uppercase. Windows and Linux keycaps keep the case of the word.
export function keycapCase(label: string): string {
  const keepCase = !isMacOS() || label.length === 1 || /^F\d+$/.test(label);
  return keepCase ? label : label.toLowerCase();
}

/** Sentinel interpolated into translated sentences where the keycaps go. */
export const KEYS_SENTINEL = "\u0000";

/**
 * A translated sentence with the user's shortcut rendered as inline kbd chips.
 * `sentence` must be produced with the placeholder set to KEYS_SENTINEL (e.g.
 * `t(key, { keys: KEYS_SENTINEL })`) so the chips land wherever the
 * translation puts them.
 */
export function KeycapSentence({
  sentence,
  codes,
  className,
  kbdClassName,
}: {
  sentence: string;
  codes: number[];
  className?: string;
  kbdClassName: string;
}) {
  const [before, after] = sentence.split(KEYS_SENTINEL);
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      {before?.trim()}
      {sortKeycodesForDisplay(codes).map((code) => (
        <kbd key={code} className={kbdClassName}>
          {keycapCase(keycodeToDisplay(code))}
        </kbd>
      ))}
      {after?.trim()}
    </span>
  );
}
