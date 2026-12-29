import * as React from "react";

import { cn } from "@/lib/utils";

function Card({
  className,
  size = "default",
  variant = "default",
  elevated = false,
  ...props
}: React.ComponentProps<"div"> & {
  /** `flush`: no spacing of its own; the content brings its padding. */
  size?: "default" | "sm" | "flush";
  variant?: "default" | "destructive";
  /** For a card that is not part of a page. */
  elevated?: boolean;
}) {
  return (
    <div
      data-slot="card"
      data-size={size}
      data-variant={variant}
      className={cn(
        "group/card bg-card text-card-foreground flex flex-col gap-6 rounded-xl border py-6 shadow-sm data-[size=flush]:py-0 data-[size=sm]:gap-3 data-[size=sm]:py-4 data-[variant=destructive]:border-destructive/50",
        elevated && "shadow-lg",
        className,
      )}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-6 group-data-[size=sm]/card:gap-1 group-data-[size=sm]/card:px-4 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6",
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn(
        "leading-none font-semibold group-data-[size=sm]/card:text-sm group-data-[size=sm]/card:leading-5 group-data-[variant=destructive]/card:text-destructive",
        className,
      )}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn(
        "text-muted-foreground text-sm group-data-[size=sm]/card:text-xs",
        className,
      )}
      {...props}
    />
  );
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className,
      )}
      {...props}
    />
  );
}

const CARD_CONTENT_GAPS = { 4: "space-y-4", 6: "space-y-6", 8: "space-y-8" };

function CardContent({
  className,
  gap,
  ...props
}: React.ComponentProps<"div"> & {
  /** Space between the children. */
  gap?: keyof typeof CARD_CONTENT_GAPS;
}) {
  return (
    <div
      data-slot="card-content"
      className={cn(
        "px-6 group-data-[size=flush]/card:px-0 group-data-[size=sm]/card:px-4",
        gap && CARD_CONTENT_GAPS[gap],
        className,
      )}
      {...props}
    />
  );
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center px-6 group-data-[size=sm]/card:gap-2 group-data-[size=sm]/card:px-4 [.border-t]:pt-6",
        className,
      )}
      {...props}
    />
  );
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
};
