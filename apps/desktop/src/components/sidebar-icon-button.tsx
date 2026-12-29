import * as React from "react";

import { SidebarMenuButton } from "@/components/ui/sidebar";

/** A compact sidebar footer button. Its label is the tooltip and the aria-label. */
export function SidebarIconButton({
  label,
  ...props
}: React.ComponentProps<typeof SidebarMenuButton> & { label: string }) {
  return (
    <SidebarMenuButton
      aria-label={label}
      // The menu button hides its tooltip in an expanded sidebar; an icon
      // needs it always.
      tooltip={{ children: label, side: "top", hidden: false }}
      {...props}
      size="icon"
    />
  );
}
