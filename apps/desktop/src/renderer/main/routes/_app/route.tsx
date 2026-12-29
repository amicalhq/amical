import { useEffect, useRef, useState } from "react";
import { useHasChanged } from "@/hooks/useHasChanged";
import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SettingsSidebar } from "../../components/settings-sidebar";
import { SiteHeader } from "@/components/site-header";
import {
  SettingsHeaderProvider,
  useSettingsHeaderActions,
} from "../../components/settings-header-actions-context";
import { RemoteConfigSurfaces } from "../../components/remote-config-surfaces";
import { AskProvider } from "../../components/ask/ask-context";
import { AskDock, useAskDockPadding } from "../../components/ask/ask-dock";

export const Route = createFileRoute("/_app")({
  component: AppLayout,
});

function AppLayout() {
  return (
    <TooltipProvider>
      <SettingsHeaderProvider>
        <AskProvider>
          <AppLayoutContent />
        </AskProvider>
      </SettingsHeaderProvider>
    </TooltipProvider>
  );
}

function AppLayoutContent() {
  const location = useLocation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [isScrolled, setIsScrolled] = useState(false);
  const { actions: headerActions } = useSettingsHeaderActions();
  const askDockPadding = useAskDockPadding();
  // The full page of a chat has its own scroll area and a fixed field.
  const isChatPage = /^\/chats\/./.test(location.pathname);

  // Reset scroll state on page change
  const isNewPage = useHasChanged(location.pathname);
  if (isNewPage) setIsScrolled(false);

  // IntersectionObserver to detect title scrolling out of view
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root) return;

    const observer = new IntersectionObserver(
      ([entry]) => setIsScrolled(!entry.isIntersecting),
      { root, threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [location.pathname]);

  const getPageTitle = (pathname: string): string => {
    if (pathname.startsWith("/notes")) {
      return "Notes";
    }

    if (pathname.startsWith("/chats")) {
      return "Chats";
    }

    if (pathname.startsWith("/history")) {
      return "History";
    }

    const routes: Record<string, string> = {
      "/settings/preferences": "Preferences",
      "/settings/dictation": "Dictation",
      "/settings/vocabulary": "Vocabulary",
      "/settings/shortcuts": "Shortcuts",
      "/settings/ai-models": "AI Models",
      "/settings/labs": "Labs",
      "/settings/advanced": "Advanced",
      "/settings/about": "About",
    };
    return routes[pathname] || "Settings";
  };

  return (
    <SidebarProvider
      style={
        {
          "--sidebar-width": "calc(var(--spacing) * 52)",
          "--header-height": "calc(var(--spacing) * 12)",
        } as React.CSSProperties
      }
    >
      <div className="flex h-screen w-screen">
        <SettingsSidebar variant="inset" />
        <SidebarInset>
          <SiteHeader
            currentView={`${getPageTitle(location.pathname)}`}
            showTitle={isScrolled}
            actions={headerActions ?? undefined}
          />
          <div className="flex flex-1 flex-col min-h-0">
            <div className="@container/settings relative flex flex-1 flex-col min-h-0 overflow-hidden">
              {isChatPage ? (
                <Outlet />
              ) : (
                <div
                  ref={scrollRef}
                  data-page-scroll
                  className="flex-1 overflow-y-auto"
                >
                  <div
                    // Bottom breathing room so the last element of any page
                    // doesn't butt against the scroll edge (top is handled by
                    // the SiteHeader above this scroll area). In a note, the
                    // end of the text must scroll free of the Ask box.
                    className={cn(
                      "mx-auto w-full max-w-(--content-max-width) flex flex-col gap-4 md:gap-6 relative px-(--content-padding)",
                      askDockPadding ?? "pb-(--content-padding)",
                    )}
                  >
                    <div
                      ref={sentinelRef}
                      className="absolute top-0 h-[60px] w-px"
                    />
                    <RemoteConfigSurfaces>
                      <Outlet />
                    </RemoteConfigSurfaces>
                  </div>
                </div>
              )}
              <AskDock />
            </div>
          </div>
        </SidebarInset>
      </div>
    </SidebarProvider>
  );
}
