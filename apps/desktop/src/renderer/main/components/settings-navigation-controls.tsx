import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { useSettingsHeaderActions } from "./settings-header-actions-context";

interface SettingsNavigationControlsProps {
  showNavigation?: boolean;
  showSidebarTrigger?: boolean;
}

export function SettingsNavigationControls({
  showNavigation = true,
  showSidebarTrigger = true,
}: SettingsNavigationControlsProps) {
  const {
    navigation: { canGoBack, canGoForward, goBack, goForward },
  } = useSettingsHeaderActions();

  return (
    <div className="absolute top-2.5 left-(--toolbar-left) flex items-center gap-1.5 [-webkit-app-region:no-drag]">
      {showSidebarTrigger ? <SidebarTrigger /> : null}
      {showNavigation ? (
        <>
          <Button
            variant="ghost"
            size="icon"
            onClick={goBack}
            disabled={!canGoBack}
            className="size-7"
            title="Go back"
            aria-label="Go back"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={goForward}
            disabled={!canGoForward}
            className="size-7"
            title="Go forward"
            aria-label="Go forward"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </>
      ) : null}
    </div>
  );
}
