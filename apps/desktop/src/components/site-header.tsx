import type { ReactNode } from "react";
import { Separator } from "@/components/ui/separator";
import { useSidebar } from "@/components/ui/sidebar";
import { useIsMobile } from "@/hooks/use-mobile";
import { SettingsNavigationControls } from "@/renderer/main/components/settings-navigation-controls";

interface SiteHeaderProps {
  currentView?: string;
  showTitle?: boolean;
  actions?: ReactNode;
}

export function SiteHeader({
  currentView,
  showTitle = true,
  actions,
}: SiteHeaderProps) {
  const isMacOS = window.electronAPI?.platform === "darwin";
  const isMobile = useIsMobile();
  const { state: sidebarState } = useSidebar();

  return (
    <>
      <div className="fixed left-0 top-0 z-50 h-[var(--titlebar-height)] w-full [-webkit-app-region:drag]">
        <SettingsNavigationControls showNavigation={!isMobile} />
        {actions ? (
          <div
            className={`absolute top-2.5 flex items-center gap-1 [-webkit-app-region:no-drag] ${isMacOS ? "right-2" : "right-[140px]"}`}
          >
            {actions}
          </div>
        ) : null}
      </div>
      {/* From md up the inset card sits 8px below the window top; pin the
          title to a 32px top row so it stays level with the toolbar. Below
          md the sidebar is a sheet, so start the title after the toolbar
          (traffic lights + sidebar toggle). */}
      <header className="flex h-[var(--header-height)] shrink-0 items-center md:items-start gap-2 backdrop-blur supports-[backdrop-filter]:bg-background sticky top-0 z-40 w-full">
        <div className="flex w-full items-center gap-1 max-md:ml-[calc(var(--toolbar-left)+2.25rem)] md:h-8">
          <div
            className={`flex items-center gap-1 py-1.5 transition-all duration-200 max-md:px-0 ${sidebarState === "expanded" ? "px-4" : "px-0"}`}
          />
          <div
            className={`flex items-center pointer-events-none select-none transition-opacity duration-200 ${showTitle ? "opacity-100" : "opacity-0"}`}
          >
            <Separator orientation="vertical" className="h-4" />
            <h1 className="text-sm font-medium">{currentView || "Amical"}</h1>
          </div>
        </div>
      </header>
    </>
  );
}
