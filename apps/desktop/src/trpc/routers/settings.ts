import { observable } from "@trpc/server/observable";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { app } from "electron";
import path from "node:path";
import { createRouter, procedure } from "../trpc";
import { dbPath, closeDatabase } from "../../db";
import type { AppSettingsData } from "../../db/schema";
import type { AppPreferences } from "../../services/settings-service";
import type { SystemInfo } from "../../services/posthog-client";
import * as fs from "fs/promises";
import {
  HISTORY_RETENTION_PERIODS,
  DEFAULT_HISTORY_RETENTION_PERIOD,
} from "../../constants/history-retention";
import { supportedLocales } from "../../i18n/shared";
import { LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES } from "../../constants/models";
import { getRelaunchArgs } from "../../main/launch-options";

// FormatterConfig schema
const FormatterConfigSchema = z.object({
  enabled: z.boolean(),
  modelId: z.string().optional(),
  fallbackModelId: z.string().optional(),
});

// Shortcut binding schema (list of keycode chords)
const SetShortcutBindingsSchema = z.object({
  type: z.enum([
    "pushToTalk",
    "toggleRecording",
    "pasteLastTranscript",
    "newNote",
    "draftMode",
  ]),
  bindings: z.array(z.array(z.number().int()).min(1)),
});

// Model providers schemas
const OpenRouterConfigSchema = z.object({
  apiKey: z.string(),
});

const OllamaConfigSchema = z.object({
  url: z.string().url().or(z.literal("")),
});

const OpenAICompatibleConfigSchema = z.object({
  apiKey: z.string(),
  baseURL: z.string().url(),
});

const ModelProvidersConfigSchema = z.object({
  openRouter: OpenRouterConfigSchema.optional(),
  ollama: OllamaConfigSchema.optional(),
  openAICompatible: OpenAICompatibleConfigSchema.optional(),
});

const DictationSettingsSchema = z.object({
  autoDetectEnabled: z.boolean(),
  languages: z.array(
    z
      .string()
      .min(1)
      .refine((v) => v !== "auto", {
        message: "Language entries must be concrete languages",
      }),
  ),
});

const LabsSettingsSchema = z.object({
  selfCorrection: z.boolean(),
});

const AppPreferencesSchema = z.object({
  launchAtLogin: z.boolean().optional(),
  minimizeToTray: z.boolean().optional(),
  showWidgetWhileInactive: z.boolean().optional(),
  showInDock: z.boolean().optional(),
  muteSystemAudio: z.boolean().optional(),
  muteDictationSounds: z.boolean().optional(),
  autoDictateOnNewNote: z.boolean().optional(),
  preserveClipboard: z.boolean().optional(),
  allowInjectedKeys: z.boolean().optional(),
});

const HistorySettingsSchema = z.object({
  retentionPeriod: z.enum(HISTORY_RETENTION_PERIODS),
});

const UIThemeSchema = z.object({
  theme: z.enum(["light", "dark", "system"]),
});

const UILocaleSchema = z.object({
  // null means "follow system locale"
  locale: z.enum(supportedLocales).nullable(),
});

const RecordingSettingsSchema = z.object({
  defaultFormat: z.enum(["wav", "mp3", "flac"]).optional(),
  sampleRate: z
    .union([
      z.literal(16000),
      z.literal(22050),
      z.literal(44100),
      z.literal(48000),
    ])
    .optional(),
  autoStopSilence: z.boolean().optional(),
  silenceThreshold: z.number().optional(),
  maxRecordingDuration: z.number().optional(),
});

export const settingsRouter = createRouter({
  // Get all settings
  getSettings: procedure.query(async ({ ctx }) => {
    try {
      const settingsService = ctx.services.settingsService;
      if (!settingsService) {
        throw new Error("SettingsService not available");
      }
      return await settingsService.getAllSettings();
    } catch (error) {
      const logger = ctx.logger;
      if (logger) {
        logger.main.error("Error getting settings:", error);
      }
      return {};
    }
  }),

  // Update transcription settings
  updateTranscriptionSettings: procedure
    .input(
      z.object({
        language: z.string().optional(),
        autoTranscribe: z.boolean().optional(),
        confidenceThreshold: z.number().optional(),
        enablePunctuation: z.boolean().optional(),
        enableTimestamps: z.boolean().optional(),
        preloadSpeechModel: z.boolean().optional(),
        localLanguageModelUnloadMinutes: z
          .literal(LOCAL_LANGUAGE_MODEL_UNLOAD_MINUTES)
          .optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      try {
        const settingsService = ctx.services.settingsService;
        if (!settingsService) {
          throw new Error("SettingsService not available");
        }

        // Check if preloadSpeechModel setting is changing
        const currentSettings =
          await settingsService.getTranscriptionSettings();
        const preloadChanged =
          input.preloadSpeechModel !== undefined &&
          currentSettings &&
          input.preloadSpeechModel !== currentSettings.preloadSpeechModel;

        // Merge with existing settings to provide all required fields
        const mergedSettings = {
          language: "en",
          autoTranscribe: true,
          confidenceThreshold: 0.5,
          enablePunctuation: true,
          enableTimestamps: false,
          ...currentSettings,
          ...input,
        };

        await settingsService.setTranscriptionSettings(mergedSettings);

        // Handle model preloading change (fire-and-forget to avoid blocking UI)
        if (preloadChanged) {
          ctx.services.transcriptionService.handleModelChange().catch((err) => {
            const logger = ctx.logger;
            logger?.main.error("Failed to handle model change:", err);
          });
        }

        return true;
      } catch (error) {
        const logger = ctx.logger;
        if (logger) {
          logger.main.error("Error updating transcription settings:", error);
        }
        throw error;
      }
    }),

  // Update recording settings
  updateRecordingSettings: procedure
    .input(RecordingSettingsSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const settingsService = ctx.services.settingsService;
        if (!settingsService) {
          throw new Error("SettingsService not available");
        }

        const currentSettings = await settingsService.getRecordingSettings();

        const mergedSettings = {
          defaultFormat: "wav" as const,
          sampleRate: 16000 as const,
          autoStopSilence: true,
          silenceThreshold: 3,
          maxRecordingDuration: 60,
          ...currentSettings,
          ...input,
        };

        await settingsService.setRecordingSettings(mergedSettings);

        const logger = ctx.logger;
        if (logger) {
          logger.main.info("Recording settings updated", mergedSettings);
        }

        return true;
      } catch (error) {
        const logger = ctx.logger;
        if (logger) {
          logger.main.error("Error updating recording settings:", error);
        }
        throw error;
      }
    }),

  // Get formatter configuration
  getFormatterConfig: procedure.query(async ({ ctx }) => {
    try {
      const settingsService = ctx.services.settingsService;
      if (!settingsService) {
        throw new Error("SettingsService not available");
      }
      return await settingsService.getFormatterConfig();
    } catch (error) {
      const logger = ctx.logger;
      if (logger) {
        logger.transcription.error("Error getting formatter config:", error);
      }
      return null;
    }
  }),

  // Set formatter configuration
  setFormatterConfig: procedure
    .input(FormatterConfigSchema)
    .mutation(async ({ input, ctx }) => {
      const settingsService = ctx.services.settingsService;
      await settingsService.setFormatterConfig(input);
      return true;
    }),
  // Get shortcuts configuration
  getShortcuts: procedure.query(async ({ ctx }) => {
    const settingsService = ctx.services.settingsService;
    if (!settingsService) {
      throw new Error("SettingsService not available");
    }
    return await settingsService.getShortcuts();
  }),
  // Whether global shortcuts can work in this session (false on Linux until
  // the helper has a key input backend)
  getShortcutSupport: procedure.query(({ ctx }) => {
    const shortcutManager = ctx.services.shortcutManager;
    return {
      available: shortcutManager?.shortcutsAvailable() ?? false,
      // Linux portal shortcuts: the system binds the keys, and some hold
      // shortcuts work as tap to start, tap to stop.
      ...(shortcutManager?.systemShortcutSupport() ?? {
        systemShortcuts: false,
        holdSupport: "any" as const,
      }),
    };
  }),
  // Replace one action's shortcut bindings
  setShortcutBindings: procedure
    .input(SetShortcutBindingsSchema)
    .mutation(async ({ input, ctx }) => {
      const shortcutManager = ctx.services.shortcutManager;
      if (!shortcutManager) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "ShortcutManager not available",
        });
      }

      const result = await shortcutManager.setShortcutBindings(
        input.type,
        input.bindings,
      );

      if (!result.valid) {
        return {
          success: false as const,
          error: result.error ?? { key: "errors.generic" },
        };
      }

      return { success: true as const, warning: result.warning };
    }),

  // Replace all shortcut bindings with the platform defaults
  resetShortcuts: procedure.mutation(async ({ ctx }) => {
    const shortcutManager = ctx.services.shortcutManager;
    if (!shortcutManager) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "ShortcutManager not available",
      });
    }
    const result = await shortcutManager.resetShortcutsToDefaults();
    if (!result.valid) {
      return {
        success: false as const,
        error: result.error ?? { key: "errors.generic" },
      };
    }
    return { success: true as const };
  }),

  // Set shortcut recording state
  setShortcutRecordingState: procedure
    .input(z.boolean())
    .mutation(async ({ input, ctx }) => {
      try {
        const shortcutManager = ctx.services.shortcutManager;
        if (!shortcutManager) {
          throw new Error("ShortcutManager not available");
        }

        shortcutManager.setIsRecordingShortcut(input);

        const logger = ctx.logger;
        if (logger) {
          logger.main.info("Shortcut recording state updated", {
            isRecording: input,
          });
        }

        return true;
      } catch (error) {
        const logger = ctx.logger;
        if (logger) {
          logger.main.error("Error setting shortcut recording state:", error);
        }
        throw error;
      }
    }),

  // Active keys subscription for shortcut recording
  activeKeysUpdates: procedure.subscription(({ ctx }) => {
    return observable<number[]>((emit) => {
      const shortcutManager = ctx.services.shortcutManager;
      const logger = ctx.logger;

      if (!shortcutManager) {
        logger?.main.warn(
          "ShortcutManager not available for activeKeys subscription",
        );
        emit.next([]);
        return () => {};
      }

      // Emit initial state
      emit.next(shortcutManager.getActiveKeys());

      // Set up listener for changes
      const handleActiveKeysChanged = (keys: number[]) => {
        emit.next(keys);
      };

      shortcutManager.on("activeKeysChanged", handleActiveKeysChanged);

      // Cleanup function
      return () => {
        shortcutManager.off("activeKeysChanged", handleActiveKeysChanged);
      };
    });
  }),

  // Recording settings subscription (e.g. preferred microphone changes).
  // Lets other windows such as the widget refresh their cached settings when
  // recording preferences change from anywhere in the app.
  // eslint-disable-next-line deprecation/deprecation
  recordingSettingsUpdates: procedure.subscription(({ ctx }) => {
    return observable<AppSettingsData["recording"]>((emit) => {
      const settingsService = ctx.services.settingsService;
      const logger = ctx.logger;

      if (!settingsService) {
        logger?.main.warn(
          "SettingsService not available for recordingSettings subscription",
        );
        return () => {};
      }

      // No initial emit — this is purely a change trigger for getSettings.
      const handleRecordingSettingsChanged = (
        recordingSettings: AppSettingsData["recording"],
      ) => {
        emit.next(recordingSettings);
      };

      settingsService.on(
        "recording-settings-changed",
        handleRecordingSettingsChanged,
      );

      return () => {
        settingsService.off(
          "recording-settings-changed",
          handleRecordingSettingsChanged,
        );
      };
    });
  }),

  // Change trigger for getDictationSettings: the tray and widget menus can
  // change the languages while Settings is open. No initial emit.
  // eslint-disable-next-line deprecation/deprecation
  dictationSettingsUpdates: procedure.subscription(({ ctx }) => {
    return observable<void>((emit) => {
      const settingsService = ctx.services.settingsService;
      const handleDictationSettingsChanged = () => emit.next();
      settingsService.on(
        "dictation-settings-changed",
        handleDictationSettingsChanged,
      );
      return () => {
        settingsService.off(
          "dictation-settings-changed",
          handleDictationSettingsChanged,
        );
      };
    });
  }),

  // Widget visibility preference, including its initial value. The widget
  // renderer combines this with its recording, draft, and toast state.
  // "Hide widget for 1 hour" reads as the preference being off.
  // eslint-disable-next-line deprecation/deprecation
  widgetVisibilityPreference: procedure.subscription(({ ctx }) => {
    return observable<boolean>((emit) => {
      const settingsService = ctx.services.settingsService;
      const windowManager = ctx.services.windowManager;
      const logger = ctx.logger;
      let active = true;
      let showWhileInactive: boolean | null = null;

      const emitVisibility = () => {
        if (showWhileInactive === null) return;
        emit.next(
          showWhileInactive && !windowManager.isWidgetTemporarilyHidden(),
        );
      };

      const handlePreferencesChanged = ({
        changes,
      }: {
        changes: Partial<AppPreferences>;
      }) => {
        if (changes.showWidgetWhileInactive !== undefined) {
          showWhileInactive = changes.showWidgetWhileInactive;
          emitVisibility();
        }
      };

      settingsService.on("preferences-changed", handlePreferencesChanged);
      windowManager.on("widget-temporary-hide-changed", emitVisibility);

      const emitInitialPreference = async () => {
        try {
          const preferences = await settingsService.getPreferences();
          if (active && showWhileInactive === null) {
            showWhileInactive = preferences.showWidgetWhileInactive;
            emitVisibility();
          }
        } catch (error) {
          logger?.main.error(
            "Failed to load widget visibility preference",
            error,
          );
        }
      };

      void emitInitialPreference();

      return () => {
        active = false;
        settingsService.off("preferences-changed", handlePreferencesChanged);
        windowManager.off("widget-temporary-hide-changed", emitVisibility);
      };
    });
  }),

  // Set the ordered microphone fallback chain (index 0 = highest priority)
  setMicrophonePriority: procedure
    .input(
      z.object({
        priority: z.array(z.object({ deviceId: z.string(), name: z.string() })),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      try {
        const settingsService = ctx.services.settingsService;
        if (!settingsService) {
          throw new Error("SettingsService not available");
        }

        await settingsService.setMicrophonePriority(input.priority);

        const logger = ctx.logger;
        if (logger) {
          logger.main.info("Microphone priority updated:", {
            priority: input.priority.map((entry) => entry.deviceId),
          });
        }

        return true;
      } catch (error) {
        const logger = ctx.logger;
        if (logger) {
          logger.main.error("Error setting microphone priority:", error);
        }
        throw error;
      }
    }),

  // Get app version
  getAppVersion: procedure.query(() => {
    return app.getVersion();
  }),

  // Get dictation settings
  getDictationSettings: procedure.query(async ({ ctx }) => {
    try {
      const settingsService = ctx.services.settingsService;
      if (!settingsService) {
        throw new Error("SettingsService not available");
      }
      return await settingsService.getDictationSettings();
    } catch (error) {
      const logger = ctx.logger;
      if (logger) {
        logger.main.error("Error getting dictation settings:", error);
      }
      return {
        autoDetectEnabled: true,
        languages: ["en"],
      };
    }
  }),

  // Set dictation settings
  setDictationSettings: procedure
    .input(DictationSettingsSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const settingsService = ctx.services.settingsService;
        if (!settingsService) {
          throw new Error("SettingsService not available");
        }

        const dictationSettings = {
          autoDetectEnabled: input.autoDetectEnabled,
          languages: input.languages,
        };

        await settingsService.setDictationSettings(dictationSettings);

        const logger = ctx.logger;
        if (logger) {
          logger.main.info("Dictation settings updated:", dictationSettings);
        }

        return true;
      } catch (error) {
        const logger = ctx.logger;
        if (logger) {
          logger.main.error("Error setting dictation settings:", error);
        }
        throw error;
      }
    }),

  // Get labs settings
  getLabsSettings: procedure.query(async ({ ctx }) => {
    try {
      const settingsService = ctx.services.settingsService;
      if (!settingsService) {
        throw new Error("SettingsService not available");
      }
      return await settingsService.getLabsSettings();
    } catch (error) {
      const logger = ctx.logger;
      if (logger) {
        logger.main.error("Error getting labs settings:", error);
      }
      return {
        selfCorrection: false,
      };
    }
  }),

  // Set labs settings
  setLabsSettings: procedure
    .input(LabsSettingsSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const settingsService = ctx.services.settingsService;
        if (!settingsService) {
          throw new Error("SettingsService not available");
        }

        await settingsService.setLabsSettings(input);

        const logger = ctx.logger;
        if (logger) {
          logger.main.info("Labs settings updated:", input);
        }

        return true;
      } catch (error) {
        const logger = ctx.logger;
        if (logger) {
          logger.main.error("Error setting labs settings:", error);
        }
        throw error;
      }
    }),

  // Get model providers configuration
  getModelProvidersConfig: procedure.query(async ({ ctx }) => {
    try {
      const settingsService = ctx.services.settingsService;
      if (!settingsService) {
        throw new Error("SettingsService not available");
      }
      return await settingsService.getModelProvidersConfig();
    } catch (error) {
      const logger = ctx.logger;
      if (logger) {
        logger.main.error("Error getting model providers config:", error);
      }
      return null;
    }
  }),

  // Set model providers configuration
  setModelProvidersConfig: procedure
    .input(ModelProvidersConfigSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const settingsService = ctx.services.settingsService;
        if (!settingsService) {
          throw new Error("SettingsService not available");
        }
        await settingsService.setModelProvidersConfig(input);

        const logger = ctx.logger;
        if (logger) {
          logger.main.info("Model providers configuration updated");
        }

        return true;
      } catch (error) {
        const logger = ctx.logger;
        if (logger) {
          logger.main.error("Error setting model providers config:", error);
        }
        throw error;
      }
    }),

  // Set OpenRouter configuration
  setOpenRouterConfig: procedure
    .input(OpenRouterConfigSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const settingsService = ctx.services.settingsService;
        if (!settingsService) {
          throw new Error("SettingsService not available");
        }
        await settingsService.setOpenRouterConfig(input);

        const logger = ctx.logger;
        if (logger) {
          logger.main.info("OpenRouter configuration updated");
        }

        return true;
      } catch (error) {
        const logger = ctx.logger;
        if (logger) {
          logger.main.error("Error setting OpenRouter config:", error);
        }
        throw error;
      }
    }),

  // Set Ollama configuration
  setOllamaConfig: procedure
    .input(OllamaConfigSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const settingsService = ctx.services.settingsService;
        if (!settingsService) {
          throw new Error("SettingsService not available");
        }
        await settingsService.setOllamaConfig(input);

        const logger = ctx.logger;
        if (logger) {
          logger.main.info("Ollama configuration updated");
        }

        return true;
      } catch (error) {
        const logger = ctx.logger;
        if (logger) {
          logger.main.error("Error setting Ollama config:", error);
        }
        throw error;
      }
    }),

  // Set OpenAI-compatible configuration
  setOpenAICompatibleConfig: procedure
    .input(OpenAICompatibleConfigSchema)
    .mutation(async ({ input, ctx }) => {
      try {
        const settingsService = ctx.services.settingsService;
        if (!settingsService) {
          throw new Error("SettingsService not available");
        }
        await settingsService.setOpenAICompatibleConfig(input);

        const logger = ctx.logger;
        if (logger) {
          logger.main.info("OpenAI-compatible configuration updated");
        }

        return true;
      } catch (error) {
        const logger = ctx.logger;
        if (logger) {
          logger.main.error("Error setting OpenAI-compatible config:", error);
        }
        throw error;
      }
    }),

  // Get data path
  getDataPath: procedure.query(() => {
    return app.getPath("userData");
  }),

  // Get log file path
  getLogFilePath: procedure.query(() => {
    const isDev = process.env.NODE_ENV === "development" || !app.isPackaged;
    return isDev
      ? path.join(app.getPath("userData"), "logs", "amical-dev.log")
      : path.join(app.getPath("logs"), "amical.log");
  }),

  // Get machine ID for display
  getMachineId: procedure.query(async ({ ctx }) => {
    const telemetryService = ctx.services.telemetryService;
    return telemetryService?.getMachineId() ?? "";
  }),

  // Get telemetry config for renderer PostHog.
  // Identity is delivered separately via api.auth.onAuthStateChange so this stays cheap to poll.
  getTelemetryConfig: procedure.query(async ({ ctx }) => {
    const telemetryService = ctx.services.telemetryService;
    return {
      apiKey: process.env.POSTHOG_API_KEY || __BUNDLED_POSTHOG_API_KEY,
      host: process.env.POSTHOG_HOST || __BUNDLED_POSTHOG_HOST,
      machineId: telemetryService?.getMachineId() ?? "",
      enabled: telemetryService?.isEnabled() ?? false,
      commonProperties: telemetryService?.getCommonProperties() ?? {},
      feedbackSurveyId:
        process.env.FEEDBACK_SURVEY_ID || __BUNDLED_FEEDBACK_SURVEY_ID,
    };
  }),

  // Sends the system info once the main process has it. It is collected
  // after startup, so getTelemetryConfig can come back without it.
  onTelemetrySystemInfo: procedure.subscription(({ ctx }) => {
    return observable<SystemInfo>((emit) => {
      const client = ctx.services.posthogClient;
      const onCollected = (systemInfo: SystemInfo) => emit.next(systemInfo);
      client.on("system-info-collected", onCollected);
      if (client.systemInfo) emit.next(client.systemInfo);

      return () => {
        client.off("system-info-collected", onCollected);
      };
    });
  }),

  // Gleap public SDK key for the footer support chat. Builds without the key
  // (source builds, CI) get an empty one, which hides the chat.
  getSupportChatConfig: procedure.query(() => ({
    apiKey: process.env.GLEAP_API_KEY || __BUNDLED_GLEAP_API_KEY,
    appVersion: app.getVersion(),
  })),

  onTelemetryEnabledChange: procedure.subscription(({ ctx }) => {
    return observable<boolean>((emit) => {
      const telemetryService = ctx.services.telemetryService;
      if (!telemetryService) {
        emit.next(false);
        return;
      }

      const onEnabledChange = (enabled: boolean) => emit.next(enabled);
      telemetryService.on("enabled-changed", onEnabledChange);
      emit.next(telemetryService.isEnabled());

      return () => {
        telemetryService.off("enabled-changed", onEnabledChange);
      };
    });
  }),

  // Download log file via save dialog
  downloadLogFile: procedure.mutation(async () => {
    const { dialog, BrowserWindow } = await import("electron");
    const isDev = process.env.NODE_ENV === "development" || !app.isPackaged;
    const logPath = isDev
      ? path.join(app.getPath("userData"), "logs", "amical-dev.log")
      : path.join(app.getPath("logs"), "amical.log");

    const focusedWindow = BrowserWindow.getFocusedWindow();
    const saveOptions = {
      defaultPath: `amical-logs-${new Date().toISOString().split("T")[0]}.log`,
      filters: [{ name: "Log Files", extensions: ["log", "txt"] }],
    };
    const { filePath } = focusedWindow
      ? await dialog.showSaveDialog(focusedWindow, saveOptions)
      : await dialog.showSaveDialog(saveOptions);

    if (filePath) {
      await fs.copyFile(logPath, filePath);
      return { success: true, path: filePath };
    }
    return { success: false };
  }),

  // Get app preferences (launch at login, minimize to tray, etc.)
  getPreferences: procedure.query(async ({ ctx }) => {
    const settingsService = ctx.services.settingsService;
    if (!settingsService) {
      throw new Error("SettingsService not available");
    }
    return await settingsService.getPreferences();
  }),

  // Update app preferences
  updatePreferences: procedure
    .input(AppPreferencesSchema)
    .mutation(async ({ input, ctx }) => {
      const settingsService = ctx.services.settingsService;
      if (!settingsService) {
        throw new Error("SettingsService not available");
      }

      await settingsService.setPreferences(input);
      // Main-process and renderer listeners apply any resulting window changes.

      // Push the injected-keys toggle to the native helper (Windows-only in
      // effect; the macOS helper no-ops). Only when it actually changed hands.
      if (input.allowInjectedKeys !== undefined) {
        const shortcutManager = ctx.services.shortcutManager;
        shortcutManager?.syncAllowInjectedKeysToNative();
      }

      return true;
    }),

  // Get history settings
  getHistorySettings: procedure.query(async ({ ctx }) => {
    const settingsService = ctx.services.settingsService;
    if (!settingsService) {
      throw new Error("SettingsService not available");
    }

    return await settingsService.getHistorySettings();
  }),

  // Update history settings
  updateHistorySettings: procedure
    .input(HistorySettingsSchema)
    .mutation(async ({ input, ctx }) => {
      const settingsService = ctx.services.settingsService;
      if (!settingsService) {
        throw new Error("SettingsService not available");
      }

      await settingsService.setHistorySettings({
        retentionPeriod:
          input.retentionPeriod ?? DEFAULT_HISTORY_RETENTION_PERIOD,
      });

      const logger = ctx.logger;
      logger?.main.info("History settings updated", input);

      return true;
    }),

  // Update UI theme
  updateUITheme: procedure
    .input(UIThemeSchema)
    .mutation(async ({ input, ctx }) => {
      const settingsService = ctx.services.settingsService;
      if (!settingsService) {
        throw new Error("SettingsService not available");
      }

      // Get current UI settings
      const currentUISettings = await settingsService.getUISettings();

      // Update with new theme
      await settingsService.setUISettings({
        ...currentUISettings,
        theme: input.theme,
      });
      // Window updates are handled via settings events in AppManager

      const logger = ctx.logger;
      if (logger) {
        logger.main.info("UI theme updated", { theme: input.theme });
      }

      return true;
    }),

  // Get UI settings
  getUISettings: procedure.query(
    async ({ ctx }): Promise<NonNullable<AppSettingsData["ui"]>> => {
      try {
        const settingsService = ctx.services.settingsService;
        if (!settingsService) {
          throw new Error("SettingsService not available");
        }
        return await settingsService.getUISettings();
      } catch (error) {
        const logger = ctx.logger;
        logger?.main.error("Error getting UI settings:", error);
        return { theme: "system" };
      }
    },
  ),

  // Update UI locale (restart required to take effect everywhere)
  updateUILocale: procedure
    .input(UILocaleSchema)
    .mutation(async ({ input, ctx }) => {
      const settingsService = ctx.services.settingsService;
      if (!settingsService) {
        throw new Error("SettingsService not available");
      }

      // Sections are replaced as a whole, so we must merge with existing UI settings.
      const currentUISettings = await settingsService.getUISettings();
      const nextUISettings: NonNullable<AppSettingsData["ui"]> = {
        ...currentUISettings,
      };

      if (input.locale === null) {
        delete nextUISettings.locale;
      } else {
        nextUISettings.locale = input.locale;
      }

      await settingsService.setUISettings(nextUISettings);

      const logger = ctx.logger;
      logger?.main.info("UI locale updated", { locale: input.locale });

      return true;
    }),

  // Restart the app (prod relaunch; dev just quits)
  restartApp: procedure.mutation(async ({ ctx }) => {
    const logger = ctx.logger;
    logger?.main.info("Restart requested from settings");

    if (process.env.NODE_ENV === "development" || !app.isPackaged) {
      // Relaunch is flaky in dev; quit so the dev runner can restart it.
      app.quit();
      return true;
    }

    app.relaunch({ args: getRelaunchArgs() });
    app.quit();
    return true;
  }),

  // Get telemetry settings
  getTelemetrySettings: procedure.query(async ({ ctx }) => {
    try {
      const settingsService = ctx.services.settingsService;
      if (!settingsService) {
        throw new Error("SettingsService not available");
      }
      return await settingsService.getTelemetrySettings();
    } catch (error) {
      const logger = ctx.logger;
      if (logger) {
        logger.main.error("Error getting telemetry settings:", error);
      }
      return { enabled: false };
    }
  }),

  // Update telemetry settings
  updateTelemetrySettings: procedure
    .input(
      z.object({
        enabled: z.boolean(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      try {
        const telemetryService = ctx.services.telemetryService;
        if (!telemetryService) {
          throw new Error("TelemetryService not available");
        }

        // Update the telemetry service state
        await telemetryService.setEnabled(input.enabled);

        const logger = ctx.logger;
        if (logger) {
          logger.main.info("Telemetry settings updated", {
            enabled: input.enabled,
          });
        }

        return true;
      } catch (error) {
        const logger = ctx.logger;
        if (logger) {
          logger.main.error("Error updating telemetry settings:", error);
        }
        throw error;
      }
    }),

  // Get update channel
  getUpdateChannel: procedure.query(async ({ ctx }) => {
    const settingsService = ctx.services.settingsService;
    return await settingsService.getUpdateChannel();
  }),

  // Set update channel
  setUpdateChannel: procedure
    .input(z.enum(["stable", "beta"]))
    .mutation(async ({ input, ctx }) => {
      const settingsService = ctx.services.settingsService;
      await settingsService.setUpdateChannel(input);

      const logger = ctx.logger;
      logger?.main.info("Update channel changed", { channel: input });

      return true;
    }),

  // Reset app - deletes database and models, then restarts
  resetApp: procedure.mutation(async ({ ctx }) => {
    try {
      const logger = ctx.logger;
      if (logger) {
        logger.main.info("Resetting app - deleting database and models");
      }

      // Close database connection before deleting
      await closeDatabase();

      // Add a small delay to ensure the connection is fully closed on Windows
      await new Promise((resolve) => setTimeout(resolve, 100));

      const userDataPath = app.getPath("userData");

      // Delete database files (main db + WAL/SHM files)
      const dbFile = path.join(userDataPath, "amical.db");
      await fs.rm(dbFile, { force: true }).catch(() => {});
      await fs.rm(`${dbFile}-wal`, { force: true }).catch(() => {});
      await fs.rm(`${dbFile}-shm`, { force: true }).catch(() => {});

      // Delete models directory
      const modelsDir = path.join(userDataPath, "models");
      await fs.rm(modelsDir, { recursive: true, force: true }).catch(() => {});

      // In development, also delete the local db file if it exists
      if (process.env.NODE_ENV === "development" || !app.isPackaged) {
        try {
          await fs.unlink(dbPath);
        } catch {
          // Ignore if file doesn't exist
        }
      }

      // Handle restart differently in development vs production
      if (process.env.NODE_ENV === "development" || !app.isPackaged) {
        //! restarting will not work properly in dev mode
        app.quit();
      } else {
        // Production mode: relaunch the app
        app.relaunch({ args: getRelaunchArgs() });
        app.quit();
      }

      return { success: true };
    } catch (error) {
      const logger = ctx.logger;
      if (logger) {
        logger.main.error("Error resetting app:", error);
      }
      throw new Error("Failed to reset app");
    }
  }),
});
// This comment prevents prettier from removing the trailing newline
