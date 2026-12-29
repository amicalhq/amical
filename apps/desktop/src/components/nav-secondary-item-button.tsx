import { type Icon } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";

import { SidebarMenuButton } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import type { SidebarCtaPalette, SidebarCtaStyle } from "@/utils/feature-flags";
import { isInternalUrl } from "@/utils/url";

export type NavSecondaryItemStyle = {
  palette?: SidebarCtaPalette;
  style?: SidebarCtaStyle;
  emoji?: string;
};

export type NavSecondaryItem = {
  id: string;
  title: string;
  url: string;
  icon: Icon;
  ctaStyle?: NavSecondaryItemStyle;
};

const CTA_PALETTES: Record<
  SidebarCtaPalette,
  { gradient: string; label: string }
> = {
  purple: { gradient: "bg-brand-gradient", label: "text-brand-foreground" },
  green: {
    gradient: "bg-linear-to-r from-success to-info",
    label: "text-success-foreground",
  },
};

const CTA_ROW = "flex h-8 w-full items-center gap-2 px-2 [&>svg]:size-4";

function NavSecondaryItemContent({
  item,
  look,
}: {
  item: NavSecondaryItem;
  look?: SidebarCtaStyle;
}) {
  const { gradient, label } = CTA_PALETTES[item.ctaStyle?.palette ?? "purple"];
  const content = (
    <>
      {item.ctaStyle?.emoji ? (
        <span className="flex size-4 shrink-0 items-center justify-center">
          {item.ctaStyle.emoji}
        </span>
      ) : (
        <item.icon />
      )}
      <span
        className={cn(
          (look === "text" || look === "shimmer") && [
            gradient,
            "bg-clip-text text-transparent",
          ],
          look === "shimmer" && "animate-shimmer",
        )}
      >
        {item.title}
      </span>
    </>
  );
  if (look === "solid")
    return (
      <div
        className={cn(CTA_ROW, "rounded-md hover:opacity-90", gradient, label)}
      >
        {content}
      </div>
    );
  if (look === "border")
    return (
      <div className={cn("w-full rounded-md p-0.5", gradient)}>
        <div
          className={cn(
            CTA_ROW,
            "rounded-sm bg-sidebar hover:bg-sidebar-accent",
          )}
        >
          {content}
        </div>
      </div>
    );
  return content;
}

export function NavSecondaryItemButton({
  item,
  isActive,
}: {
  item: NavSecondaryItem;
  isActive: boolean;
}) {
  const look = item.ctaStyle && (item.ctaStyle.style ?? "solid");
  // These bring their own background.
  const size = look === "solid" || look === "border" ? "flush" : "default";
  const content = <NavSecondaryItemContent item={item} look={look} />;

  if (!isInternalUrl(item.url)) {
    return (
      <SidebarMenuButton
        size={size}
        onClick={async () => {
          await window.electronAPI.openExternal(item.url);
        }}
      >
        {content}
      </SidebarMenuButton>
    );
  }

  return (
    <SidebarMenuButton
      size={size}
      tooltip={item.title}
      isActive={isActive}
      render={
        <Link
          to={item.url}
          aria-label={item.title}
          activeProps={{
            className: "active",
          }}
        />
      }
    >
      {content}
    </SidebarMenuButton>
  );
}
