import { app, type BrowserWindow, type Rectangle } from "electron";

// The widget shape is an X11 feature. A native Wayland run keeps the full
// window. Electron's default ("auto") uses Wayland on a Wayland session.
function linuxWidgetUsesX11(): boolean {
  const ozone = app.commandLine.getSwitchValue("ozone-platform");
  if (ozone === "x11") return true;
  if (ozone === "wayland") return false;
  return !(
    process.env.XDG_SESSION_TYPE === "wayland" && process.env.WAYLAND_DISPLAY
  );
}

/**
 * Linux does not forward mouse moves to a window that ignores the mouse, so
 * the pill could never see the pointer again. On X11, while the widget ignores
 * the mouse, its window is shaped to the pill and any notification card
 * instead, each with its shadow. Clicks outside the shape reach the window
 * below, and the pill and the card still get the pointer, so their hover gives
 * back the full window. The shape also clips drawing, so any other visible
 * content (toasts, draft review) comes with a pass-through reason that removes
 * the shape.
 */
export class LinuxWidgetShape {
  private ignoresMouse = false;
  private hitAreas: Rectangle[] = [];

  constructor(private readonly getWidget: () => BrowserWindow | null) {}

  setIgnoresMouse(ignore: boolean): void {
    this.ignoresMouse = ignore;
    this.apply();
  }

  setHitAreas(areas: Rectangle[]): void {
    this.hitAreas = areas;
    this.apply();
  }

  private apply(): void {
    const widget = this.getWidget();
    if (!widget || widget.isDestroyed() || !linuxWidgetUsesX11()) return;
    const areas = this.ignoresMouse ? this.hitAreas : [];
    const margin = 16;
    // On X11 an empty list gives an empty shape (an invisible window), not
    // the full window, so the full window is one rectangle.
    const { width, height } = widget.getBounds();
    widget.setShape(
      areas.length > 0
        ? areas.map((area) => ({
            x: Math.max(0, area.x - margin),
            y: Math.max(0, area.y - margin),
            width: area.width + 2 * margin,
            height: area.height + 2 * margin,
          }))
        : [{ x: 0, y: 0, width, height }],
    );
  }
}
