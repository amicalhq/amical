import type { ParseKeys } from "i18next";
import { BILLING_RETURN_PATH } from "../constants/web-app";
import { ErrorCodes, type ErrorCode } from "./error";

export type WidgetNotificationType =
  | "no_audio"
  | "empty_transcript"
  | "transcription_failed"
  | "recording_duration_warning"
  | "recording_auto_stopped"
  | "vocabulary_learned"
  | "paste_missed"
  | "copied_to_clipboard"
  | "bluetooth_mic";

// "info": a neutral tip (plain title, no error chime).
export type WidgetNotificationTone = "error" | "success" | "info";

export type WidgetNotificationActionIcon = "discord";

export type I18nText = {
  key: ParseKeys;
  params?: Record<string, string | number>;
};

export type LocalizedText = string | I18nText;

/** A main-process command an action runs (through tRPC) instead of navigating. */
export type WidgetNotificationCommand =
  | { kind: "undoLearnedVocabulary"; entries: { id: string; word: string }[] }
  // Opens the web app at `returnPath`, already signed in.
  | { kind: "openWebSession"; returnPath: string }
  // Writes `text` to the clipboard.
  | { kind: "copyText"; text: string };

export interface WidgetNotificationAction {
  label: LocalizedText;
  icon?: WidgetNotificationActionIcon;
  navigateTo?: string; // Route to navigate to in main window
  externalUrl?: string; // External URL to open
  command?: WidgetNotificationCommand;
}

export interface WidgetNotificationConfig {
  tone?: WidgetNotificationTone; // Defaults to "error"
  title: LocalizedText;
  description?: LocalizedText;
  subDescription?: LocalizedText;
  primaryAction?: WidgetNotificationAction;
  secondaryAction?: WidgetNotificationAction;
}

export interface WidgetNotification {
  id: string;
  type: WidgetNotificationType;
  tone?: WidgetNotificationTone; // Defaults to "error"
  title: LocalizedText;
  description?: LocalizedText; // Pre-filled description, or generated via template on frontend
  subDescription?: LocalizedText;
  errorCode?: ErrorCode; // For transcription_failed
  traceId?: string; // For cloud debugging
  primaryAction?: WidgetNotificationAction;
  secondaryAction?: WidgetNotificationAction;
  timestamp: number;
}

// Fallback template function to generate description with mic name (used on frontend when description not provided)
export const getNotificationDescription = (
  type: WidgetNotificationType,
  microphoneName: string,
): I18nText | undefined => {
  switch (type) {
    case "no_audio":
      return {
        key: "widget.notifications.description.noAudio",
        params: { microphone: microphoneName },
      };
    case "empty_transcript":
      return {
        key: "widget.notifications.description.emptyTranscript",
        params: { microphone: microphoneName },
      };
    case "transcription_failed":
      return { key: "widget.notifications.description.transcriptionFailed" };
    case "recording_duration_warning":
      return {
        key: "widget.notifications.description.recordingDurationWarning",
      };
    case "recording_auto_stopped":
      return {
        key: "widget.notifications.description.recordingAutoStopped",
      };
    case "copied_to_clipboard":
    case "vocabulary_learned":
    case "paste_missed":
      return undefined;
  }
};

// Resolve the description shown in a widget notification toast. Precedence:
// an explicit uiMessage always wins; otherwise no_audio/empty_transcript with a
// resolved microphone name use the "…from {mic}" template; everything else falls
// back to the type's default description (with any params injected).
export const buildNotificationDescription = (
  type: WidgetNotificationType,
  config: WidgetNotificationConfig,
  data: {
    uiMessage?: string;
    params?: Record<string, string | number>;
  },
): LocalizedText | undefined => {
  if (data.uiMessage != null) return data.uiMessage;

  const microphoneName =
    typeof data.params?.microphone === "string"
      ? data.params.microphone
      : undefined;
  if (microphoneName && (type === "no_audio" || type === "empty_transcript")) {
    return getNotificationDescription(type, microphoneName);
  }

  const fallback = config.description;
  if (!fallback || !data.params || typeof fallback === "string") {
    return fallback;
  }
  return { ...fallback, params: { ...fallback.params, ...data.params } };
};

// Discord support server URL (same as sidebar Community link)
export const DISCORD_SUPPORT_URL = "https://amical.ai/community";
// Billing, opened from the cap toast; `from` tells the page where the click came from.
export const QUOTA_BILLING_PATH = `${BILLING_RETURN_PATH}?from=quota`;

const MICROPHONE_NOTIFICATION_CONFIG: WidgetNotificationConfig = {
  title: { key: "widget.notifications.type.noAudio.title" },
  // Fallback description; no_audio replaces it with the microphone template,
  // while capture failures can replace it with the browser's exact message.
  description: { key: "widget.notifications.type.noAudio.description" },
  primaryAction: {
    label: { key: "widget.notifications.action.configureMicrophone" },
    navigateTo: "/settings/dictation",
  },
  secondaryAction: {
    label: { key: "widget.notifications.action.support" },
    icon: "discord",
    externalUrl: DISCORD_SUPPORT_URL,
  },
};

// Config keyed by error code.
export const ERROR_CODE_CONFIG: Record<ErrorCode, WidgetNotificationConfig> = {
  [ErrorCodes.AUTH_REQUIRED]: {
    title: { key: "widget.notifications.errorCode.authRequired.title" },
    description: {
      key: "widget.notifications.errorCode.authRequired.description",
    },
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.logIn" },
      navigateTo: "/settings/ai-models",
    },
    secondaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  [ErrorCodes.RATE_LIMIT_EXCEEDED]: {
    title: { key: "widget.notifications.errorCode.rateLimitExceeded.title" },
    description: {
      key: "widget.notifications.errorCode.rateLimitExceeded.description",
    },
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.viewUsage" },
      navigateTo: "/settings/ai-models",
    },
    secondaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  [ErrorCodes.QUOTA_EXCEEDED]: {
    title: { key: "widget.notifications.errorCode.quotaExceeded.title" },
    description: {
      key: "widget.notifications.errorCode.quotaExceeded.description",
    },
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.upgradePlan" },
      command: { kind: "openWebSession", returnPath: QUOTA_BILLING_PATH },
    },
    secondaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  [ErrorCodes.INTERNAL_SERVER_ERROR]: {
    title: { key: "widget.notifications.errorCode.internalServerError.title" },
    description: {
      key: "widget.notifications.errorCode.internalServerError.description",
    },
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
    secondaryAction: {
      label: { key: "widget.notifications.action.viewHistory" },
      navigateTo: "/history",
    },
  },
  [ErrorCodes.IDLE_TIMEOUT]: {
    title: { key: "widget.notifications.errorCode.idleTimeout.title" },
    description: {
      key: "widget.notifications.errorCode.idleTimeout.description",
    },
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.viewHistory" },
      navigateTo: "/history",
    },
    secondaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  [ErrorCodes.UNKNOWN]: {
    title: { key: "widget.notifications.errorCode.unknown.title" },
    description: { key: "widget.notifications.errorCode.unknown.description" },
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.viewHistory" },
      navigateTo: "/history",
    },
    secondaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  [ErrorCodes.NETWORK_ERROR]: {
    title: { key: "widget.notifications.errorCode.networkError.title" },
    description: {
      key: "widget.notifications.errorCode.networkError.description",
    },
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.settings" },
      navigateTo: "/settings",
    },
    secondaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  [ErrorCodes.MODEL_MISSING]: {
    title: { key: "widget.notifications.errorCode.modelMissing.title" },
    description: {
      key: "widget.notifications.errorCode.modelMissing.description",
    },
    primaryAction: {
      label: { key: "widget.notifications.action.aiModels" },
      navigateTo: "/settings/ai-models",
    },
    secondaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  [ErrorCodes.RETRY_IN_PROGRESS]: {
    title: { key: "widget.notifications.errorCode.retryInProgress.title" },
    description: {
      key: "widget.notifications.errorCode.retryInProgress.description",
    },
  },
  [ErrorCodes.WORKER_INITIALIZATION_FAILED]: {
    title: {
      key: "widget.notifications.errorCode.workerInitializationFailed.title",
    },
    description: {
      key: "widget.notifications.errorCode.workerInitializationFailed.description",
    },
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  [ErrorCodes.WORKER_CRASHED]: {
    title: { key: "widget.notifications.errorCode.workerCrashed.title" },
    description: {
      key: "widget.notifications.errorCode.workerCrashed.description",
    },
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  [ErrorCodes.LOCAL_TRANSCRIPTION_FAILED]: {
    title: {
      key: "widget.notifications.errorCode.localTranscriptionFailed.title",
    },
    description: {
      key: "widget.notifications.errorCode.localTranscriptionFailed.description",
    },
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.viewHistory" },
      navigateTo: "/history",
    },
    secondaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  [ErrorCodes.LOCAL_TRANSCRIPTION_UNSUPPORTED]: {
    title: {
      key: "widget.notifications.errorCode.localTranscriptionUnsupported.title",
    },
    description: {
      key: "widget.notifications.errorCode.localTranscriptionUnsupported.description",
    },
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.aiModels" },
      navigateTo: "/settings/ai-models",
    },
    secondaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  [ErrorCodes.MICROPHONE_CAPTURE_FAILED]: MICROPHONE_NOTIFICATION_CONFIG,
  [ErrorCodes.DRAFT_REQUIRES_LANGUAGE_MODEL]: {
    title: {
      key: "widget.notifications.errorCode.draftRequiresLanguageModel.title",
    },
    description: {
      key: "widget.notifications.errorCode.draftRequiresLanguageModel.description",
    },
    primaryAction: {
      label: { key: "widget.notifications.action.dictationSettings" },
      navigateTo: "/settings/dictation",
    },
  },
};

export const WIDGET_NOTIFICATION_CONFIG: Record<
  WidgetNotificationType,
  WidgetNotificationConfig
> = {
  no_audio: MICROPHONE_NOTIFICATION_CONFIG,
  empty_transcript: {
    title: { key: "widget.notifications.type.emptyTranscript.title" },
    description: {
      key: "widget.notifications.type.emptyTranscript.description",
    }, // Fallback, replaced by template
    subDescription: { key: "widget.notifications.recordingSaved" },
    primaryAction: {
      label: { key: "widget.notifications.action.configureMicrophone" },
      navigateTo: "/settings/dictation",
    },
    secondaryAction: {
      label: { key: "widget.notifications.action.support" },
      icon: "discord",
      externalUrl: DISCORD_SUPPORT_URL,
    },
  },
  recording_duration_warning: {
    title: {
      key: "widget.notifications.type.recordingDurationWarning.title",
    },
    description: {
      key: "widget.notifications.type.recordingDurationWarning.description",
    },
  },
  recording_auto_stopped: {
    title: {
      key: "widget.notifications.type.recordingAutoStopped.title",
    },
    description: {
      key: "widget.notifications.type.recordingAutoStopped.description",
    },
  },
  // Paste fallback: the transcript is on the clipboard for a manual paste.
  copied_to_clipboard: {
    tone: "success",
    title: { key: "widget.notifications.type.copiedToClipboard.title" },
    description: {
      key: "widget.notifications.type.copiedToClipboard.description",
    },
  },
  // Title and actions are built by the vocabulary learning service per toast.
  vocabulary_learned: {
    title: { key: "widget.notifications.type.vocabularyLearned.title" },
  },
  // The recording router adds the transcript preview and Copy per toast.
  paste_missed: {
    title: { key: "widget.notifications.type.pasteMissed.title" },
    description: { key: "widget.notifications.type.pasteMissed.description" },
  },
  bluetooth_mic: {
    title: { key: "widget.notifications.type.bluetoothMic.title" },
    description: { key: "widget.notifications.type.bluetoothMic.description" },
    primaryAction: {
      label: { key: "widget.notifications.action.configureMicrophone" },
      navigateTo: "/settings/dictation",
    },
  },
  // Placeholder for type checking - actual config comes from ERROR_CODE_CONFIG
  transcription_failed: ERROR_CODE_CONFIG[ErrorCodes.UNKNOWN],
};

export const WIDGET_NOTIFICATION_TIMEOUT = 7_000;
