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
    <div
      style={{
        position: "fixed",
        bottom: 0,
        left: 0,
        right: 0,
        pointerEvents: "auto",
        zIndex: 9999,
      }}
    >
      <Toaster
        position="bottom-center"
        offset={{ bottom: `calc(var(${PILL_HEIGHT_VAR}, 8px) + 16px)` }}
        className="toaster group transition-[bottom] duration-200"
      />
    </div>
  );
};
