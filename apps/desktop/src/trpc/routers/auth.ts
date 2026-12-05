import { observable } from "@trpc/server/observable";
import { shell } from "electron";
import { z } from "zod";
import { WEB_APP_ORIGIN } from "../../constants/web-app";
import { createRouter, procedure } from "../trpc";
import { logger } from "../../main/logger";
import { runAuthEffect, type AuthState } from "../../services/auth-service";
import {
  getLogoutStatus,
  logoutAndClearUserData,
  syncBeforeLogout,
} from "../../services/logout";

export const authRouter = createRouter({
  // Get current auth status
  getAuthStatus: procedure.query(async ({ ctx }) => {
    const authService = ctx.services.authService;

    const authState = await runAuthEffect(authService.getAuthState());
    const isAuthenticated = await runAuthEffect(authService.isAuthenticated());

    return {
      isAuthenticated,
      userId: authState?.userInfo?.sub || null,
      userEmail: authState?.userInfo?.email || null,
      userName: authState?.userInfo?.name || null,
    };
  }),

  // Dev-only: surface the current ID token for manual API testing. Gated so the
  // raw token is never exposed via tRPC in a production build.
  getIdToken: procedure.mutation(async ({ ctx }) => {
    if (process.env.NODE_ENV !== "development") {
      throw new Error("Only available in development");
    }
    const authService = ctx.services.authService;
    return { token: await runAuthEffect(authService.getIdToken()) };
  }),

  // Initiate login flow
  login: procedure
    .input(z.object({ signUp: z.boolean().optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const authService = ctx.services.authService;

      await runAuthEffect(authService.login(input));

      // The actual authentication will complete via the deep link callback
      return {
        success: true,
        message: "Login initiated - please complete in your browser",
      };
    }),

  // `returnPath` starts with "/", so the fallback URL stays on the web app.
  openWebSession: procedure
    .input(
      z
        .object({ returnPath: z.string().startsWith("/").optional() })
        .optional(),
    )
    .mutation(async ({ ctx, input }) => {
      const authService = ctx.services.authService;
      const returnPath = input?.returnPath ?? "/";
      try {
        await runAuthEffect(authService.openWebSession(returnPath));
      } catch (error) {
        // Signed out, or the handoff failed: open the page anyway; the browser asks to sign in.
        logger.main.warn(
          "Web-session handoff failed, opening directly:",
          error,
        );
        await shell.openExternal(`${WEB_APP_ORIGIN}${returnPath}`);
      }
      return { success: true };
    }),

  getLogoutStatus: procedure.query(() => getLogoutStatus()),

  syncBeforeLogout: procedure.mutation(({ ctx }) =>
    syncBeforeLogout(ctx.services),
  ),

  // Logout
  logout: procedure.mutation(({ ctx }) => logoutAndClearUserData(ctx.services)),

  // Subscribe to auth state changes
  // Using Observable instead of async generator due to Symbol.asyncDispose conflict
  // eslint-disable-next-line deprecation/deprecation
  onAuthStateChange: procedure.subscription(({ ctx }) => {
    return observable<{
      eventType: "initial" | "authenticated" | "signed-out" | "auth-error";
      isAuthenticated: boolean;
      userId: string | null;
      userEmail: string | null;
      userName: string | null;
      error?: string;
    }>((emit) => {
      const authService = ctx.services.authService;

      // Define handlers once (not in a loop)
      const handleAuthenticated = async (authState: AuthState) => {
        logger.main.info("Auth state changed - authenticated");
        emit.next({
          eventType: "authenticated",
          isAuthenticated: true,
          userId: authState.userInfo?.sub || null,
          userEmail: authState.userInfo?.email || null,
          userName: authState.userInfo?.name || null,
        });
      };

      const handleLoggedOut = () => {
        logger.main.info("Auth state changed - logged out");
        emit.next({
          eventType: "signed-out",
          isAuthenticated: false,
          userId: null,
          userEmail: null,
          userName: null,
        });
      };

      const handleAuthError = (error: Error) => {
        logger.main.error("Auth error:", error);
        emit.next({
          eventType: "auth-error",
          isAuthenticated: false,
          userId: null,
          userEmail: null,
          userName: null,
          error: error.message,
        });
      };

      // Attach listeners once
      authService.on("authenticated", handleAuthenticated);
      authService.on("logged-out", handleLoggedOut);
      authService.on("auth-error", handleAuthError);

      // Send initial state
      void runAuthEffect(authService.getAuthState())
        .then((state) => {
          emit.next({
            eventType: "initial",
            isAuthenticated: state?.isAuthenticated || false,
            userId: state?.userInfo?.sub || null,
            userEmail: state?.userInfo?.email || null,
            userName: state?.userInfo?.name || null,
          });
        })
        .catch((error: unknown) => {
          logger.main.error("Failed to read initial auth state:", error);
        });

      // Cleanup function - removes listeners when subscription ends
      return () => {
        authService.off("authenticated", handleAuthenticated);
        authService.off("logged-out", handleLoggedOut);
        authService.off("auth-error", handleAuthError);
      };
    });
  }),

  // Check if cloud model requires auth
  isCloudModelSelected: procedure.query(async ({ ctx }) => {
    const modelService = ctx.services.modelService;
    if (!modelService) {
      return false;
    }

    const selectedModelId = await modelService.getSelectedModel();
    if (!selectedModelId) {
      return false;
    }

    // Check if it's a cloud model
    const { AVAILABLE_MODELS } = await import("../../constants/models");
    const model = AVAILABLE_MODELS.find((m) => m.id === selectedModelId);

    return model?.provider === "Amical Cloud";
  }),
});
