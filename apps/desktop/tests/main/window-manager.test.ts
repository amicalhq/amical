import { afterEach, describe, expect, it, vi } from "vitest";
import { type BrowserWindow, screen } from "electron";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import {
  SettingsServiceTag,
  WindowManagerTag,
} from "../../src/main/runtime/tags";
import { WindowManager } from "../../src/main/core/window-manager";
import { getMainWindowBounds } from "../../src/main/core/windows/main-window-bounds";
import type { SettingsService } from "../../src/services/settings-service";

/**
 * The window lifecycle events the tRPC handler layer rides for attach/detach
 * (see TrpcHandlerLive and trpc-window-bridge.test.ts). The timing is
 * load-bearing: "window-closing" fires during Electron's pre-destruction
 * "close" — detaching an already-destroyed window would throw inside
 * electron-trpc, and skipping the detach would leak subscription cleanups.
 * One block per window type, since each has its own creation path and close
 * handler.
 */
describe("WindowManager lifecycle events", () => {
  let closeScope: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (closeScope) {
      await closeScope();
      closeScope = null;
    }
  });

  // The manager is only constructible through its Live layer (see
  // tests/README.md).
  const buildManager = async (mainWindow?: Electron.Rectangle) => {
    const settingsService = {
      getUISettings: vi.fn(async () => ({
        theme: "system",
        locale: "en",
        mainWindow,
      })),
      setUISettings: vi.fn(async () => undefined),
    } as unknown as SettingsService;

    const scope = Effect.runSync(Scope.make());
    const ctx = await Effect.runPromise(
      Layer.build(
        WindowManager.Live.pipe(
          Layer.provide(Layer.succeed(SettingsServiceTag, settingsService)),
        ),
      ).pipe(Scope.provide(scope)),
    );
    closeScope = () => Effect.runPromise(Scope.close(scope, Exit.void));

    const manager = Context.get(ctx, WindowManagerTag);
    const created: BrowserWindow[] = [];
    // Capture destruction state AT event time — the point of riding "close"
    // rather than "closed" is that the window is still live in the event.
    const closing: { window: BrowserWindow; destroyedAtEvent: boolean }[] = [];
    manager.on("window-created", (window) => created.push(window));
    manager.on("window-closing", (window) =>
      closing.push({ window, destroyedAtEvent: window.isDestroyed() }),
    );
    return { manager, created, closing, settingsService };
  };

  const expectCloseThenRecreate = async (
    created: BrowserWindow[],
    closing: { window: BrowserWindow; destroyedAtEvent: boolean }[],
    recreate: () => Promise<void>,
  ) => {
    expect(created).toHaveLength(1);

    created[0].close();
    expect(closing).toHaveLength(1);
    expect(closing[0].window).toBe(created[0]);
    expect(closing[0].destroyedAtEvent).toBe(false);

    await recreate();
    expect(created).toHaveLength(2);
    expect(created[1]).not.toBe(created[0]);
  };

  it("restores the main window on a display to the left of the primary", async () => {
    const saved = { x: -1120, y: 80, width: 920, height: 630 };
    vi.mocked(screen.getDisplayMatching).mockReturnValueOnce({
      ...screen.getPrimaryDisplay(),
      workArea: { x: -1280, y: 22, width: 1280, height: 778 },
    });
    const { manager, created } = await buildManager(saved);
    await manager.createOrShowMainWindow();
    expect(created[0].getBounds()).toEqual(saved);
  });

  it("uses outer dimensions for saved rectangles and content dimensions for defaults", () => {
    expect(getMainWindowBounds().useContentSize).toBe(true);
    expect(
      getMainWindowBounds({ x: 120, y: 90, width: 960, height: 640 })
        .useContentSize,
    ).toBe(false);
  });

  it("keeps the whole window visible after a monitor is removed", async () => {
    const { manager, created } = await buildManager({
      x: 2600,
      y: -100,
      width: 960,
      height: 1400,
    });
    await manager.createOrShowMainWindow();
    expect(created[0].getBounds()).toEqual({
      x: 960,
      y: 0,
      width: 960,
      height: 1040,
    });
  });

  it.each([0, NaN, 2 ** 32])(
    "keeps the default size for an invalid width of %s",
    async (width) => {
      const { manager, created } = await buildManager({
        x: 40,
        y: 80,
        width,
        height: 720,
      });
      await manager.createOrShowMainWindow();
      expect(created[0].getBounds()).toMatchObject({
        width: 1200,
        height: 800,
      });
    },
  );

  it("debounces changes and flushes the normal bounds before close", async () => {
    const { manager, created, settingsService } = await buildManager();
    await manager.createOrShowMainWindow();
    const win = created[0];
    const bounds = { x: 130, y: 90, width: 900, height: 660 };
    vi.useFakeTimers();
    try {
      win.setBounds(bounds);
      win.emit("move");
      win.emit("resize");
      expect(settingsService.setUISettings).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(500);
      expect(settingsService.setUISettings).toHaveBeenCalledTimes(1);
      expect(settingsService.setUISettings).toHaveBeenCalledWith({
        mainWindow: bounds,
      });

      const normal = { ...bounds, x: 200 };
      vi.spyOn(win, "getNormalBounds").mockReturnValue(normal);
      win.emit("move");
      win.close();
      await vi.advanceTimersByTimeAsync(500);
      expect(settingsService.setUISettings).toHaveBeenCalledTimes(2);
      expect(settingsService.setUISettings).toHaveBeenLastCalledWith({
        mainWindow: normal,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("main window: created → closing (pre-destruction) → recreated", async () => {
    const { manager, created, closing } = await buildManager();

    await manager.createOrShowMainWindow();

    await expectCloseThenRecreate(created, closing, () =>
      manager.createOrShowMainWindow(),
    );
  });

  it("widget window: created → closing (pre-destruction) → recreated", async () => {
    const { manager, created, closing } = await buildManager();

    await manager.createWidgetWindow();

    await expectCloseThenRecreate(created, closing, () =>
      manager.createWidgetWindow(),
    );
  });

  it("onboarding window: created → closing (pre-destruction) → recreated", async () => {
    const { manager, created, closing } = await buildManager();

    await manager.createOrShowOnboardingWindow();

    await expectCloseThenRecreate(created, closing, () =>
      manager.createOrShowOnboardingWindow(),
    );
  });

  it("notes window: created → closing (pre-destruction) → recreated", async () => {
    const { manager, created, closing } = await buildManager();

    // open() is fire-and-forget (bounds load is async before creation).
    manager.openNotesWindow();
    await vi.waitFor(() => expect(created).toHaveLength(1));

    created[0].close();
    expect(closing).toHaveLength(1);
    expect(closing[0].window).toBe(created[0]);
    expect(closing[0].destroyedAtEvent).toBe(false);

    manager.openNotesWindow();
    await vi.waitFor(() => expect(created).toHaveLength(2));
    expect(created[1]).not.toBe(created[0]);
  });
});
