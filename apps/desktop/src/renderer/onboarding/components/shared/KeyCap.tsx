import { getKeyFromKeycode, keycodeToLegend } from "@/utils/keycode-map";
import { keycapCase } from "@/components/keycap-sentence";
import { cn } from "@/lib/utils";
import { Globe } from "lucide-react";

/**
 * A single keyboard keycap: the glyph (or the Fn globe) top-right, the word
 * bottom-left, single characters large and centred. Turns indigo and presses down while `active` — used to show the
 * configured dictation shortcut lighting up while physically held.
 */
export function KeyCap({
  keycode,
  active,
}: {
  keycode: number;
  active: boolean;
}) {
  const { glyph, word, right } = keycodeToLegend(keycode);
  // The globe mirrors the physical Fn key on Mac keyboards.
  const corner =
    getKeyFromKeycode(keycode) === "Fn" ? <Globe size={15} /> : glyph;
  const isSingleCharacter = word.length === 1;
  return (
    <div
      className={cn(
        "relative flex h-[78px] min-w-[78px] select-none whitespace-nowrap rounded-2xl border border-b-4 border-border bg-secondary px-3.5 py-3 text-foreground shadow-md transition-all duration-150",
        isSingleCharacter ? "items-center justify-center" : "items-end",
        active &&
          "translate-y-0.5 scale-105 border-brand/70 bg-brand text-brand-foreground ring-4 ring-brand/25",
      )}
    >
      {corner && (
        <span
          className={cn(
            "absolute right-3.5 top-3 text-sm font-medium leading-none [&_svg]:size-[15px]",
            active ? "text-brand-foreground/85" : "text-muted-foreground",
          )}
        >
          {corner}
        </span>
      )}
      <span
        className={
          isSingleCharacter
            ? "text-xl font-semibold leading-none"
            : "text-sm font-medium leading-none"
        }
      >
        {keycapCase(right ? `Right ${word}` : word)}
      </span>
    </div>
  );
}
