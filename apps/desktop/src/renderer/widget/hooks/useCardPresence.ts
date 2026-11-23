import { useEffect, useRef, useState } from "react";

// How long a closing card takes to shrink back into the FAB (globals.css).
export const CARD_EXIT_MS = 240;

/**
 * The card to draw: `card` while it is open, then the last open card for
 * CARD_EXIT_MS while it plays its exit animation (`closing`).
 */
export function useCardPresence<T>(card: T | null): {
  card: T | null;
  closing: boolean;
} {
  const lastCard = useRef(card);
  if (card !== null) lastCard.current = card;
  const open = card !== null;
  const [exited, setExited] = useState(!open);

  useEffect(() => {
    if (open) {
      setExited(false);
      return;
    }
    const timeout = setTimeout(() => setExited(true), CARD_EXIT_MS);
    return () => clearTimeout(timeout);
  }, [open]);

  if (open) return { card, closing: false };
  return exited
    ? { card: null, closing: false }
    : { card: lastCard.current, closing: true };
}
