import { useEffect, useState } from "react";
import { api } from "@/trpc/react";
import { Mic, Accessibility, Check } from "lucide-react";
import { OnboardingLayout } from "../shared/OnboardingLayout";
import { InfoRow, SkipPill } from "../shared/ui";
import { NavigationButtons } from "../shared/NavigationButtons";
import {
  OnboardingScreen,
  type AccessibilityPermission,
} from "../../../../types/onboarding";
import { Trans, useTranslation } from "react-i18next";

interface PermissionsScreenProps {
  onNext: () => void;
  onBack: () => void;
  permissions: {
    microphone: "granted" | "denied" | "not-determined";
    accessibility: AccessibilityPermission;
  };
  platform: string;
  checkPermissions: () => Promise<void>;
}

/**
 * Permissions screen - handles microphone and accessibility permissions.
 * Rebuilt to the locked mock: icon tile + copy + a status
 * pill (Granted) or a pending "Grant" affordance that drives the real
 * request/openSettings flow. Real polling/request logic is preserved.
 */
export function PermissionsScreen({
  onNext,
  onBack,
  permissions,
  platform,
  checkPermissions,
}: PermissionsScreenProps) {
  const { t } = useTranslation();
  const [isRequestingMic, setIsRequestingMic] = useState(false);
  const [micOpenTried, setMicOpenTried] = useState(false);
  const isWindows = platform === "win32";

  // tRPC mutations
  const requestMicPermission =
    api.onboarding.requestMicrophonePermission.useMutation();
  const openExternal = api.onboarding.openExternal.useMutation();
  const requestAccessibilityPermission =
    api.onboarding.requestAccessibilityPermission.useMutation();
  const { mutate: trackEvent } = api.telemetry.trackEvent.useMutation();

  // macOS 27.3 and later: another list, with more steps to add the app
  const { data: hasOverrideList } =
    api.onboarding.hasProtectionOverrideList.useQuery();

  const allPermissionsGranted =
    permissions.microphone === "granted" &&
    (permissions.accessibility === "granted" || platform !== "darwin");

  // Poll for permission changes continuously to keep UI in sync
  useEffect(() => {
    // Always poll to detect permission changes in real-time
    const interval = setInterval(async () => {
      await checkPermissions();
    }, 2000);

    return () => {
      clearInterval(interval);
    };
  }, [checkPermissions]);

  useEffect(() => {
    trackEvent({
      event: "onboarding_permission_status",
      payload: {
        microphone: permissions.microphone,
        accessibility: permissions.accessibility,
      },
    });
  }, [permissions.microphone, permissions.accessibility, trackEvent]);

  const handleRequestMicrophone = async () => {
    setIsRequestingMic(true);
    try {
      if (isWindows) {
        // Electron cannot ask Windows for mic access. Windows may show its
        // prompt only when an app opens the mic, so open it once, close it,
        // and let the status check decide what the row shows.
        await navigator.mediaDevices
          .getUserMedia({ audio: true })
          .then((stream) => stream.getTracks().forEach((track) => track.stop()))
          .catch(() => {}); // Blocked: the status check below decides.
      } else {
        await requestMicPermission.mutateAsync();
      }
      await checkPermissions();
    } finally {
      if (isWindows) setMicOpenTried(true);
      setIsRequestingMic(false);
    }
  };

  const handleOpenMicrophoneSettings = async () => {
    // Open platform-specific microphone privacy settings
    const url =
      platform === "darwin"
        ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        : "ms-settings:privacy-microphone";
    await openExternal.mutateAsync({ url });
  };

  const grantedPill = (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600/10 px-3 py-1.5 text-[13px] font-semibold text-emerald-600 dark:bg-emerald-400/10 dark:text-emerald-400">
      <Check size={14} />
      {t("onboarding.permissions.status.granted")}
    </span>
  );

  // Windows: try the mic once, then settings. macOS: ask only when not-determined.
  const canRequestMic = isWindows
    ? !micOpenTried
    : permissions.microphone === "not-determined";
  const micBlockedOnWindows =
    isWindows && micOpenTried && permissions.microphone !== "granted";
  const handleMicAction = canRequestMic
    ? handleRequestMicrophone
    : handleOpenMicrophoneSettings;
  const micActionLabel = isRequestingMic
    ? t("onboarding.permissions.actions.requesting")
    : canRequestMic
      ? t("onboarding.permissions.actions.request")
      : t("onboarding.permissions.actions.openSettings");

  const accessibilityDescription = (
    <>
      {permissions.accessibility === "limited"
        ? t("onboarding.permissions.accessibility.override.limited")
        : t("onboarding.permissions.accessibility.description")}
      {hasOverrideList && permissions.accessibility !== "granted" && (
        <ol className="mt-2 list-decimal space-y-1 pl-4">
          {(["add", "choose", "confirm"] as const).map((step) => (
            <li key={step}>
              <Trans
                i18nKey={`onboarding.permissions.accessibility.override.${step}`}
                components={{ strong: <strong /> }}
              />
            </li>
          ))}
        </ol>
      )}
    </>
  );

  return (
    <OnboardingLayout
      screen={OnboardingScreen.Permissions}
      title={t("onboarding.permissions.title")}
      subtitle={t("onboarding.permissions.subtitle")}
      footer={
        <NavigationButtons
          onBack={onBack}
          onNext={onNext}
          disableNext={!allPermissionsGranted}
        />
      }
    >
      <div className="flex w-full max-w-[560px] animate-ob-rise flex-col gap-[11px]">
        <InfoRow
          className="gap-[15px] px-[19px] py-[17px]"
          tileClassName="size-[38px]"
          icon={<Mic size={20} />}
          title={t("onboarding.permissions.microphone.title")}
          description={
            micBlockedOnWindows
              ? t("onboarding.permissions.microphone.windowsBlocked")
              : t("onboarding.permissions.microphone.description")
          }
          trailing={
            permissions.microphone === "granted" ? (
              grantedPill
            ) : (
              <SkipPill
                onClick={() => void handleMicAction()}
                disabled={isRequestingMic}
              >
                {micActionLabel}
              </SkipPill>
            )
          }
        />

        {/* Accessibility (macOS only) */}
        {platform === "darwin" && (
          <InfoRow
            className="gap-[15px] px-[19px] py-[17px]"
            tileClassName="size-[38px]"
            icon={<Accessibility size={20} />}
            title={
              hasOverrideList
                ? t("onboarding.permissions.accessibility.override.title")
                : t("onboarding.permissions.accessibility.title")
            }
            description={accessibilityDescription}
            trailing={
              permissions.accessibility === "granted" ? (
                grantedPill
              ) : (
                <SkipPill
                  onClick={() => requestAccessibilityPermission.mutate()}
                >
                  {t("onboarding.permissions.actions.openSettings")}
                </SkipPill>
              )
            }
          />
        )}
      </div>
    </OnboardingLayout>
  );
}
