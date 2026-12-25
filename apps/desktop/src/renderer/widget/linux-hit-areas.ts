import { trpcClient } from "@/trpc/react";

const hitAreas = new Map<
  HTMLElement,
  { x: number; y: number; width: number; height: number }
>();

const pushHitAreas = () => {
  trpcClient.widget.setHitAreas
    .mutate([...hitAreas.values()])
    .catch((error) => {
      console.error("Failed to report the widget hit areas", error);
    });
};

/**
 * Linux only: while the widget ignores the mouse, main clips the widget window
 * to the reported elements (the pill, a notification card), so clicks
 * elsewhere reach the window below. An element that is visible without a
 * pass-through reason must report itself, or the clip hides it. Reports the
 * element's rectangle now and on every size change, until the returned
 * function is called.
 */
export const reportWidgetHitArea = (element: HTMLElement): (() => void) => {
  if (window.electronAPI?.platform !== "linux") return () => undefined;
  const report = () => {
    // The layout box, not getBoundingClientRect: a card that grows into view
    // starts as a small transformed box, and the clip must fit its final size.
    let x = 0;
    let y = 0;
    for (
      let node: Element | null = element;
      node instanceof HTMLElement;
      node = node.offsetParent
    ) {
      x += node.offsetLeft;
      y += node.offsetTop;
    }
    const { offsetWidth: width, offsetHeight: height } = element;
    hitAreas.set(element, { x, y, width, height });
    pushHitAreas();
  };
  const observer = new ResizeObserver(report);
  observer.observe(element);
  window.addEventListener("resize", report);
  report();
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", report);
    hitAreas.delete(element);
    pushHitAreas();
  };
};
