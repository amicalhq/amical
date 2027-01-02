import type { PermissionGuideView } from "../../types/permission-guide";

export type Side = "left" | "right";

/** Space between a card and the System Settings window. */
const GAP = 16;
/** Space between a card and the edge of the display. */
export const EDGE = 12;

/** The narrowest card that is easy to read. */
const MIN_WIDTH = 170;

/**
 * Puts a card beside the System Settings window. It changes sides when there
 * is no space, and gets narrower when neither side has enough. On a display
 * that is too small for this, it covers the side away from the button.
 */
export function placeCard(
  { target, displayWidth }: PermissionGuideView,
  preferredSide: Side,
  preferredWidth: number,
): { side: Side; left: number; width: number } {
  const targetRight = target.x + target.width;
  const space = {
    left: target.x - GAP - EDGE,
    right: displayWidth - targetRight - GAP - EDGE,
  };
  const otherSide = preferredSide === "left" ? "right" : "left";
  if (Math.max(space.left, space.right) < MIN_WIDTH) {
    return {
      side: otherSide,
      width: MIN_WIDTH,
      left: otherSide === "left" ? EDGE : displayWidth - EDGE - MIN_WIDTH,
    };
  }
  const side =
    space[preferredSide] >= Math.min(preferredWidth, space[otherSide])
      ? preferredSide
      : otherSide;
  const width = Math.min(preferredWidth, space[side]);
  return {
    side,
    width,
    left: side === "left" ? target.x - GAP - width : targetRight + GAP,
  };
}
