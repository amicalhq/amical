import { z } from "zod";
import { systemPreferences, shell, app } from "electron";
import { observable } from "@trpc/server/observable";
import { createRouter, procedure } from "../trpc";
import {
  OnboardingPreferencesSchema,
  OnboardingScreenSchema,
  OnboardingStateSchema,
  type AccessibilityPermission,
  type ModelRecommendation,
  type OnboardingFeatureFlags,
} from "../../types/onboarding";
import type { PermissionGuideView } from "../../types/permission-guide";
import { logger } from "../../main/logger";
import { hasProtectionOverrideList } from "../../utils/os-version";

export const onboardingRouter = createRouter({
  // --------------------------------------------------------------------------
  // Queries
  // --------------------------------------------------------------------------

  /**
   * Get current onboarding state from database
   */
  getState: procedure.query(async ({ ctx }) => {
    try {
      const onboardingService = ctx.services.onboardingService;

      const state = await onboardingService.getOnboardingState();
      return state;
    } catch (error) {
      logger.main.error("Failed to get onboarding state:", error);
      throw error;
    }
  }),

  /**
   * Get system recommendation for model selection
   */
  getSystemRecommendation: procedure.query(
    async ({ ctx }): Promise<ModelRecommendation> => {
      try {
        const onboardingService = ctx.services.onboardingService;

        const recommendation =
          await onboardingService.getSystemRecommendation();
        return recommendation;
      } catch (error) {
        logger.main.error("Failed to get system recommendation:", error);
        throw error;
      }
    },
  ),

  /**
   * Get recommended local model ID based on hardware
   */
  getRecommendedLocalModel: procedure.query(({ ctx }): string => {
    const onboardingService = ctx.services.onboardingService;
    return onboardingService.getRecommendedLocalModelId();
  }),

  /**
   * Check if onboarding is needed
   */
  needsOnboarding: procedure.query(async ({ ctx }) => {
    try {
      const onboardingService = ctx.services.onboardingService;

      const result = await onboardingService.checkNeedsOnboarding();
      return result;
    } catch (error) {
      logger.main.error("Failed to check onboarding needs:", error);
      // On error, assume onboarding not needed
      return {
        needed: false,
        reason: {
          forceOnboarding: false,
          notCompleted: false,
          missingPermissions: false,
        },
      };
    }
  }),

  /**
   * Get feature flags for screen visibility
   */
  getFeatureFlags: procedure.query(
    async ({ ctx }): Promise<OnboardingFeatureFlags> => {
      try {
        const onboardingService = ctx.services.onboardingService;

        const flags = onboardingService.getFeatureFlags();
        return flags;
      } catch (error) {
        logger.main.error("Failed to get feature flags:", error);
        // Return all screens enabled on error
        return {
          skipWelcome: false,
          skipFeatures: false,
          skipDiscovery: false,
          skipModels: false,
        };
      }
    },
  ),

  // --------------------------------------------------------------------------
  // Mutations
  // --------------------------------------------------------------------------

  /**
   * Save onboarding preferences (called after each screen)
   */
  savePreferences: procedure
    .input(OnboardingPreferencesSchema)
    .mutation(
      async ({
        input,
        ctx,
      }): Promise<{ success: boolean; message?: string }> => {
        try {
          const onboardingService = ctx.services.onboardingService;

          await onboardingService.savePreferences(input);
          logger.main.debug("Saved onboarding preferences:", input);

          return { success: true };
        } catch (error) {
          logger.main.error("Failed to save onboarding preferences:", error);
          return {
            success: false,
            message: error instanceof Error ? error.message : "Unknown error",
          };
        }
      },
    ),

  /**
   * Mark a dictation try-it step active/inactive. AppManager reacts: it lifts
   * the global shortcut suppression so push-to-talk works exactly as in
   * production, and brings up the real recording widget (the audio-capture
   * surface). Output flows through the normal paste path into the onboarding
   * window's focused field.
   */
  setDictationTryIt: procedure
    .input(z.object({ active: z.boolean() }))
    .mutation(({ input, ctx }): { success: boolean } => {
      const onboardingService = ctx.services.onboardingService;

      onboardingService.setTryItActive(input.active);
      return { success: true };
    }),

  /**
   * Apply the chosen speech model once its prerequisite is met — called when the
   * sign-in (cloud) or download (local) step completes, so the model is selected
   * before the try-it segment instead of only at completion. Idempotent.
   */
  applySelectedModel: procedure.mutation(
    async ({ ctx }): Promise<{ success: boolean }> => {
      const onboardingService = ctx.services.onboardingService;

      await onboardingService.applySelectedModel();
      return { success: true };
    },
  ),

  /**
   * Record how a step with an optional action was exited (completed vs
   * skipped) — the activation signal for e.g. the dictation try-its.
   */
  trackStepResult: procedure
    .input(
      z.object({
        screen: OnboardingScreenSchema,
        outcome: z.enum(["completed", "skipped"]),
      }),
    )
    .mutation(({ input, ctx }): { success: boolean } => {
      const onboardingService = ctx.services.onboardingService;

      onboardingService.trackStepResult(input.screen, input.outcome);
      return { success: true };
    }),

  /**
   * Complete onboarding and save final state
   */
  complete: procedure
    .input(OnboardingStateSchema)
    .mutation(async ({ input, ctx }): Promise<{ success: boolean }> => {
      try {
        const onboardingService = ctx.services.onboardingService;

        // Complete onboarding through the service
        // AppManager handles window closing and relaunch decision
        await onboardingService.completeOnboardingFlow(input);

        logger.main.info("Onboarding completed successfully", {
          state: input,
        });

        return { success: true };
      } catch (error) {
        logger.main.error("Failed to complete onboarding:", error);
        throw error;
      }
    }),

  /**
   * Cancel onboarding
   */
  cancel: procedure.mutation(async ({ ctx }) => {
    try {
      const onboardingService = ctx.services.onboardingService;

      await onboardingService.cancelOnboardingFlow();

      return { success: true };
    } catch (error) {
      logger.main.error("Failed to cancel onboarding:", error);
      throw error;
    }
  }),

  /**
   * Reset onboarding state (for testing)
   */
  reset: procedure.mutation(async ({ ctx }) => {
    try {
      const onboardingService = ctx.services.onboardingService;

      await onboardingService.resetOnboarding();
      logger.main.info("Onboarding state reset");

      return { success: true };
    } catch (error) {
      logger.main.error("Failed to reset onboarding:", error);
      throw error;
    }
  }),

  /**
   * Get skipped screens based on feature flags
   */
  getSkippedScreens: procedure.query(async ({ ctx }) => {
    try {
      const onboardingService = ctx.services.onboardingService;

      const skippedScreens = onboardingService.getSkippedScreens();
      return skippedScreens;
    } catch (error) {
      logger.main.error("Failed to get skipped screens:", error);
      return [];
    }
  }),

  /**
   * Check microphone permission status
   */
  checkMicrophonePermission: procedure.query(async (): Promise<string> => {
    try {
      const status = systemPreferences.getMediaAccessStatus("microphone");
      logger.main.debug("Microphone permission status:", status);
      return status;
    } catch (error) {
      logger.main.error("Failed to check microphone permission:", error);
      return "not-determined";
    }
  }),

  /**
   * Check accessibility permission status
   */
  checkAccessibilityPermission: procedure.query(
    async ({ ctx }): Promise<AccessibilityPermission> => {
      try {
        // For non-macOS platforms, accessibility permission is not required
        if (process.platform !== "darwin") {
          return "granted";
        }

        const hasPermission =
          systemPreferences.isTrustedAccessibilityClient(false);
        logger.main.debug("Accessibility permission status:", hasPermission);
        if (!hasPermission) return "denied";

        const { nativeBridge } = ctx.services;
        if (!nativeBridge || !hasProtectionOverrideList()) return "granted";

        // Electron's check is also true when the user allowed only some apps.
        const status = await nativeBridge.getAccessibilityStatus();
        if (!status.hasFullAccess) return "limited";
        await ctx.services.permissionGuideService.finish();
        if (status.needsRestart) nativeBridge.restartHelper();
        return "granted";
      } catch (error) {
        logger.main.error("Failed to check accessibility permission:", error);
        return "denied";
      }
    },
  ),

  /**
   * Whether macOS lists this app under "System & App Protection Override"
   */
  hasProtectionOverrideList: procedure.query(() => hasProtectionOverrideList()),

  /** What the permission guide shows now; null shows nothing. */
  permissionGuide: procedure.subscription(({ ctx }) => {
    return observable<PermissionGuideView | null>((emit) => {
      const { permissionGuideService } = ctx.services;
      const push = () => emit.next(permissionGuideService.getView());
      const unsubscribe = permissionGuideService.onChange(push);
      push();
      return unsubscribe;
    });
  }),

  /**
   * Get current platform
   */
  getPlatform: procedure.query(async (): Promise<string> => {
    return process.platform;
  }),

  /**
   * Request microphone permission
   */
  requestMicrophonePermission: procedure.mutation(
    async (): Promise<boolean> => {
      try {
        const status = await systemPreferences.askForMediaAccess("microphone");
        logger.main.info("Microphone permission requested, status:", status);
        return status;
      } catch (error) {
        logger.main.error("Failed to request microphone permission:", error);
        return false;
      }
    },
  ),

  /**
   * Request accessibility permission (opens System Preferences)
   */
  requestAccessibilityPermission: procedure.mutation(
    async ({ ctx }): Promise<void> => {
      try {
        if (process.platform === "darwin") {
          const hasOverrideList = hasProtectionOverrideList();
          // macOS 27.3 shows no dialog for this. It puts the app in the "+" menu
          // of the list, so that the user does not have to look for it.
          if (hasOverrideList) {
            systemPreferences.isTrustedAccessibilityClient(true);
          }

          // Open System Preferences to Privacy & Security > Accessibility
          await shell.openExternal(
            hasOverrideList
              ? "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility"
              : "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
          );
          if (hasOverrideList) ctx.services.permissionGuideService.start();

          logger.main.info(
            "Opened System Preferences for accessibility permission",
          );
        }
      } catch (error) {
        logger.main.error("Failed to request accessibility permission:", error);
        throw error;
      }
    },
  ),

  /**
   * Quit the application
   */
  quitApp: procedure.mutation(async (): Promise<void> => {
    try {
      logger.main.info("Quitting application from onboarding");
      app.quit();
    } catch (error) {
      logger.main.error("Failed to quit application:", error);
      throw error;
    }
  }),

  /**
   * Open external URL
   */
  openExternal: procedure
    .input(z.object({ url: z.string().url() }))
    .mutation(async ({ ctx, input }): Promise<void> => {
      try {
        // The guide is only for its own list, not for the microphone settings.
        await ctx.services.permissionGuideService.stop();
        await shell.openExternal(input.url);
        logger.main.debug("Opened external URL:", input.url);
      } catch (error) {
        logger.main.error("Failed to open external URL:", error);
        throw error;
      }
    }),

  /**
   * Log error message
   */
  logError: procedure
    .input(
      z.object({
        message: z.string(),
        args: z.array(z.unknown()).optional(),
      }),
    )
    .mutation(async ({ input }): Promise<void> => {
      try {
        logger.main.error(
          `[Onboarding] ${input.message}`,
          ...(input.args || []),
        );
      } catch (error) {
        // Fallback if logging fails
        console.error("Failed to log error:", error);
      }
    }),
});
