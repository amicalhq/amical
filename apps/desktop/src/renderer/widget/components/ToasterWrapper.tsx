import React from "react";
import { Toaster } from "@/components/ui/sonner";

/** The height of the pill, set by it; the toasts are always above it. */
export const PILL_HEIGHT_VAR = "--pill-height";

/**
 * Pure positioning wrapper for widget toasts. Each toast makes the window
 * clickable only while the pointer is on it (WidgetToast).
 */
export const ToasterWrapper: React.FC = () => {
  return (
    <div className="pointer-events-auto fixed inset-x-0 bottom-0 z-[9999]">
      <Toaster
        position="bottom-center"
        offset={{ bottom: `calc(var(${PILL_HEIGHT_VAR}, 8px) + 16px)` }}
      />
    </div>
  );
};
