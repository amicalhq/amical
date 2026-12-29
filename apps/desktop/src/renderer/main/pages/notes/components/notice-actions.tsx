import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { api } from "@/trpc/react";
import { APP_SETTINGS, SYSTEM_SETTINGS } from "./settings-pages";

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

/** Opens a page of the settings of the app. */
export function AppSettingsButton({
  page,
}: {
  page: keyof typeof APP_SETTINGS;
}) {
  const { t } = useTranslation();
  const { label, link } = APP_SETTINGS[page];
  return (
    <Link
      {...link}
      className={buttonVariants({ variant: "outline", size: "sm" })}
    >
      {t(label)}
    </Link>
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
