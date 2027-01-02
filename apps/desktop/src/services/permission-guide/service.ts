import { isDeepStrictEqual } from "node:util";
import { Cause, Effect, Fiber, Layer } from "effect";
import { app, screen, type BrowserWindow } from "electron";
import type { GetSystemSettingsStateResult } from "@amical/types";
import { logger } from "../../main/logger";
import type { WindowManager } from "../../main/core/window-manager";
import { addRelease, up } from "../../main/runtime/layer-helpers";
import {
  AppScopeTag,
  NativeBridgeTag,
  PermissionGuideServiceTag,
  WindowManagerTag,
} from "../../main/runtime/tags";
import type { PermissionGuideView } from "../../types/permission-guide";
import type { NativeBridge } from "../platform/native-bridge-service";
import { findScreen, nextProgress, type GuideProgress } from "./steps";

const POLL_INTERVAL_MS = 100;

/**
 * Shows the user where to click in System Settings to give the app full access
 * (macOS 27.3 and later). It only reads where the System Settings windows are;
 * the guide window lets every click through.
 */
export class PermissionGuideService {
  private fiber: Fiber.Fiber<void> | null = null;
  private view: PermissionGuideView | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly nativeBridge: NativeBridge | null,
    private readonly windowManager: WindowManager,
  ) {}

  static readonly Live: Layer.Layer<
    PermissionGuideServiceTag,
    never,
    NativeBridgeTag | WindowManagerTag | AppScopeTag
  > = Layer.effect(
    PermissionGuideServiceTag,
    Effect.gen(function* () {
      const service = new PermissionGuideService(
        yield* NativeBridgeTag,
        yield* WindowManagerTag,
      );
      yield* addRelease(
        yield* AppScopeTag,
        "Stopping permission guide...",
        "permissionGuideService",
        () => service.stop(),
      );
      up("permissionGuideService");
      return service;
    }),
  );

  getView(): PermissionGuideView | null {
    return this.view;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runs until the app has full access or the user closes System Settings. */
  start(): void {
    if (this.fiber || !this.nativeBridge) return;
    this.fiber = Effect.runFork(
      Effect.acquireUseRelease(
        Effect.sync(() => this.windowManager.createPermissionGuideWindow()),
        (window) => this.follow(this.nativeBridge!, window),
        (window) =>
          Effect.sync(() => {
            this.fiber = null;
            this.setView(null);
            if (!window.isDestroyed()) window.close();
          }),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            if (Cause.hasInterruptsOnly(cause)) return;
            logger.main.error("Permission guide failed", {
              error: Cause.squash(cause),
            });
          }),
        ),
      ),
    );
  }

  /** Call this when the app has full access, before the helper restarts. */
  async finish(): Promise<void> {
    if (!this.fiber) return;
    await this.stop();
    this.showSetupWindow();
  }

  async stop(): Promise<void> {
    if (this.fiber) await Effect.runPromise(Fiber.interrupt(this.fiber));
  }

  private follow(nativeBridge: NativeBridge, window: BrowserWindow) {
    return Effect.gen({ self: this }, function* () {
      let wasRunning = false;
      let progress: GuideProgress = { step: "add", choseSomeApps: false };
      while (true) {
        // finish() must not leave a request behind in a helper that restarts.
        const state = yield* Effect.uninterruptible(
          Effect.tryPromise(() => nativeBridge.getSystemSettingsState()),
        );
        if (state.hasFullAccess) {
          this.showSetupWindow();
          return;
        }
        // It can take a moment to open after the start.
        if (wasRunning && !state.isRunning) return;
        wasRunning = state.isRunning;

        const found = state.isFrontmost ? findScreen(state.windows) : null;
        if (found) {
          progress = nextProgress(progress, found.screen, state.hasPermission);
        }
        this.setView(
          found && this.createView(progress.step, found.window, state, window),
        );
        yield* Effect.sleep(POLL_INTERVAL_MS);
      }
    });
  }

  private showSetupWindow(): void {
    // System Settings is the active app at this moment.
    app.focus({ steal: true });
    this.windowManager.focusOnboardingWindow();
  }

  private createView(
    step: GuideProgress["step"],
    target: GetSystemSettingsStateResult["windows"][number],
    { isRightToLeft, buttons }: GetSystemSettingsStateResult,
    window: BrowserWindow,
  ): PermissionGuideView | null {
    // The user knows what to do with the password window.
    if (step === "password") return null;
    const { workArea } = screen.getDisplayMatching(target);
    if (!isDeepStrictEqual(window.getBounds(), workArea)) {
      window.setBounds(workArea);
    }
    return {
      step,
      target: {
        x: target.x - workArea.x,
        y: target.y - workArea.y,
        width: target.width,
        height: target.height,
      },
      displayWidth: workArea.width,
      isRightToLeft,
      buttons,
    };
  }

  private setView(view: PermissionGuideView | null): void {
    if (isDeepStrictEqual(view, this.view)) return;
    this.view = view;
    for (const listener of this.listeners) listener();
  }
}
