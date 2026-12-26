import { isWindows } from "@/utils/platform";

/** The pages of the system settings that a message about a note opens. */
export const SYSTEM_SETTINGS = {
  microphoneAccess: {
    label: "settings.notes.meeting.openSettings",
    url: isWindows()
      ? "ms-settings:privacy-microphone"
      : "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  },
  // Windows has no permission for this.
  systemAudioAccess: {
    label: "settings.notes.meeting.openSettings",
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture",
  },
  // A recording uses the microphone that is selected in the system.
  soundInput: {
    label: "settings.notes.meeting.notice.microphoneSettings",
    url: isWindows()
      ? "ms-settings:sound"
      : "x-apple.systempreferences:com.apple.preference.sound?input",
  },
} as const;

/** The same for the settings of the app. */
export const APP_SETTINGS = {
  speechModels: {
    label: "settings.notes.meeting.transcript.speechSettings",
    link: { to: "/settings/ai-models", search: { tab: "speech" } },
  },
  languageModels: {
    label: "settings.notes.meeting.summary.noLanguageModel.settings",
    link: { to: "/settings/ai-models", search: { tab: "language" } },
  },
  // The default language model, chosen there, also writes the summaries.
  selectLanguageModel: {
    label: "settings.notes.meeting.summary.problem.chooseModel",
    link: { to: "/settings/ai-models", search: { tab: "language" } },
  },
} as const;
