import * as React from "react";
import {
  IconBookFilled,
  IconBrandDiscordFilled,
  IconChevronLeft,
  IconDownload,
  IconInfoCircle,
  IconSettings,
} from "@tabler/icons-react";
import { Link, useLocation } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { NavMain } from "@/components/nav-main";
import {
  NavSecondary,
  type NavSecondaryItem,
} from "@/components/nav-secondary";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { useFeatureFlag } from "@/hooks/useFeatureFlag";
import { useUpdateState } from "@/hooks/useUpdateState";
import {
  parseSidebarCtaPayload,
  SIDEBAR_CTA_FEATURE_FLAG,
} from "@/utils/feature-flags";
import { CommandSearchButton } from "./command-search-button";
import { CreateNoteButton } from "./create-note-button";
import { NavCloud } from "./nav-cloud";
import { RemoteConfigSidebarSlot } from "./remote-config-surfaces";
import { SettingsNavigationControls } from "./settings-navigation-controls";
import { StarNudge } from "./star-nudge";
import { UsageMeter } from "./usage-meter";
import { appNavItems, SETTINGS_NAV_ITEMS } from "../lib/settings-navigation";
import { useAskStatus } from "./ask/ask-context";

export function SettingsSidebar({
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  const { t } = useTranslation();
  const location = useLocation();
  const { isMobile } = useSidebar();
  const sidebarCtaFlag = useFeatureFlag(SIDEBAR_CTA_FEATURE_FLAG);
  const isSettingsSidebar = location.pathname.startsWith("/settings");
  const updateState = useUpdateState();

  const sidebarCtaPayload = sidebarCtaFlag.enabled
    ? parseSidebarCtaPayload(sidebarCtaFlag.payload)
    : null;

  const { enabled: askEnabled } = useAskStatus();
  const appItems = appNavItems(askEnabled).map(({ titleKey, url, icon }) => ({
    title: t(titleKey),
    url,
    icon: typeof icon === "string" ? undefined : icon,
  }));
  const settingsEntryItem = {
    title: t("menu.settings"),
    url: "/settings/preferences",
    icon: IconSettings,
  };
  const settingsNavItems = SETTINGS_NAV_ITEMS.map(
    ({ titleKey, url, icon }) => ({
      title: t(titleKey),
      url,
      icon: typeof icon === "string" ? undefined : icon,
    }),
  );
  const navMain = isSettingsSidebar
    ? settingsNavItems
    : [...appItems, settingsEntryItem];

  const helpLinks: NavSecondaryItem[] = [
    {
      id: "docs",
      title: t("settings.sidebar.docs"),
      url: "https://amical.ai/docs",
      icon: IconBookFilled,
    },
    {
      id: "community",
      title: t("settings.sidebar.community"),
      url: "https://amical.ai/community",
      icon: IconBrandDiscordFilled,
    },
  ];

  const navSecondaryCta: NavSecondaryItem | null = sidebarCtaPayload
    ? {
        id: "sidebar-cta",
        title: sidebarCtaPayload.text,
        url: sidebarCtaPayload.url,
        icon: IconInfoCircle,
        ctaStyle: {
          palette: sidebarCtaPayload.palette,
          style: sidebarCtaPayload.style,
          emoji: sidebarCtaPayload.emoji,
        },
      }
    : null;

  const updateReadyButton =
    updateState === "downloaded" ? (
      <SidebarMenuItem>
        <SidebarMenuButton
          variant="brand"
          render={
            <Link
              to="/settings/about"
              search={{ focusUpdate: true }}
              aria-label={t("settings.about.update.ready")}
            />
          }
        >
          <IconDownload />
          <span>{t("settings.about.update.sidebarCta")}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    ) : null;

  const appHeader = (
    <SidebarHeader className="-mb-1">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            size="header"
            className="inline-flex"
            render={<div />}
          >
            <img
              src="assets/logo.svg"
              alt={t("settings.sidebar.logoAlt")}
              className="!size-7 mr-0.5"
            />
            <span className="font-semibold">{t("settings.sidebar.brand")}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem className="mb-1">
          <CreateNoteButton />
        </SidebarMenuItem>
        <SidebarMenuItem>
          <CommandSearchButton />
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarHeader>
  );

  const settingsHeader = (
    <SidebarHeader className="-mb-1">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            size="header"
            render={
              <Link
                to="/history"
                aria-label={t("settings.sidebar.backToApp")}
              />
            }
          >
            <IconChevronLeft />
            <span>{t("settings.sidebar.backToApp")}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <div className="inline-flex items-center gap-2.5 w-full px-2 py-1.5 font-semibold">
            {t("menu.settings")}
          </div>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <CommandSearchButton />
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarHeader>
  );

  return (
    <Sidebar collapsible="offcanvas" {...props}>
      <div className="relative h-[var(--titlebar-height)] shrink-0 [-webkit-app-region:drag]">
        {isMobile ? <SettingsNavigationControls /> : null}
      </div>
      {isSettingsSidebar ? settingsHeader : appHeader}
      <SidebarContent>
        <NavMain items={navMain} />
      </SidebarContent>
      <SidebarFooter>
        <RemoteConfigSidebarSlot fallback={<StarNudge />} />
        <NavSecondary
          cta={navSecondaryCta}
          items={helpLinks}
          prefix={<NavCloud />}
          beforeAuth={
            <>
              <UsageMeter />
              {updateReadyButton}
            </>
          }
        />
      </SidebarFooter>
    </Sidebar>
  );
}
