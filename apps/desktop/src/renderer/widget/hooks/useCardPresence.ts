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
  // Not state: `card` can be a new object in each render.
  const lastCard = useRef(card);
  // oxlint-disable-next-line react/refs -- The render that closes the card needs the last one.
  if (card !== null) lastCard.current = card;
  const open = card !== null;
  const [exited, setExited] = useState(!open);
  if (open && exited) setExited(false);

  useEffect(() => {
    if (open) return;
    const timeout = setTimeout(() => setExited(true), CARD_EXIT_MS);
    return () => clearTimeout(timeout);
  }, [open]);

  if (open) return { card, closing: false };
  return exited
    ? { card: null, closing: false }
    : // oxlint-disable-next-line react/refs -- As above.
      { card: lastCard.current, closing: true };
}
