import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api } from "@/trpc/react";

const SYSTEM_SETTINGS = {
  microphoneAccess: {
    label: "settings.notes.meeting.openSettings",
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  },
  systemAudioAccess: {
    label: "settings.notes.meeting.openSettings",
    url: "x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture",
  },
  // A recording uses the microphone that is selected in macOS.
  soundInput: {
    label: "settings.notes.meeting.notice.microphoneSettings",
    url: "x-apple.systempreferences:com.apple.preference.sound?input",
  },
} as const;

/** Opens a page of the system settings. */
export function SystemSettingsButton({
  page,
}: {
  page: keyof typeof SYSTEM_SETTINGS;
}) {
  const { t } = useTranslation();
  const { label, url } = SYSTEM_SETTINGS[page];
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void window.electronAPI.openExternal(url)}
    >
      {t(label)}
    </Button>
  );
}

const APP_SETTINGS = {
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

/** Opens a page of the settings of the app. */
export function AppSettingsButton({
  page,
}: {
  page: keyof typeof APP_SETTINGS;
}) {
  const { t } = useTranslation();
  const { label, link } = APP_SETTINGS[page];
  return (
    <Button variant="outline" size="sm" asChild>
      <Link {...link}>{t(label)}</Link>
    </Button>
  );
}

export function SignInButton() {
  const { t } = useTranslation();
  const login = api.auth.login.useMutation({
    onSuccess: () => {
      toast.info(t("settings.aiModels.speech.toast.loginInBrowser"));
    },
    onError: () => {
      toast.error(t("settings.aiModels.speech.toast.loginStartFailed"));
    },
  });
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={login.isPending}
      onClick={() => login.mutate()}
    >
      {t("settings.notes.meeting.signIn")}
    </Button>
  );
}
