import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-all disabled:pointer-events-none disabled:opacity-50 aria-busy:opacity-100 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-xs hover:bg-primary/90",
        destructive:
          "bg-destructive text-white shadow-xs hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/60",
        outline:
          "border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50",
        secondary:
          "bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80",
        ghost:
          "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50",
        "outline-destructive":
          "border bg-background text-destructive shadow-xs hover:bg-accent dark:bg-input/30 dark:border-input dark:hover:bg-input/50",
        /** On a `bg-muted` area. */
        "ghost-on-muted": "hover:bg-background",
        "ghost-muted":
          "text-muted-foreground hover:bg-accent hover:text-foreground dark:hover:bg-accent/50",
        "ghost-destructive": "text-destructive hover:bg-destructive/10",
        link: "text-primary underline-offset-4 hover:underline",
        "link-muted":
          "text-muted-foreground underline-offset-4 hover:text-foreground hover:underline",
        brand: "bg-brand text-brand-foreground shadow-xs hover:bg-brand/90",
        "brand-soft":
          "border border-brand/30 bg-brand/7 text-brand-accent shadow-xs hover:bg-brand/15",
        info: "bg-info text-info-foreground shadow-xs hover:bg-info/90",
        "info-soft":
          "border border-info/30 bg-info/7 text-info shadow-xs hover:bg-info/15",
        warning:
          "bg-warning text-warning-foreground shadow-xs hover:bg-warning/90",
        "warning-soft":
          "border border-warning/30 bg-warning/7 text-warning shadow-xs hover:bg-warning/15",
        success:
          "bg-success text-success-foreground shadow-xs hover:bg-success/90",
        "success-soft":
          "border border-success/30 bg-success/7 text-success shadow-xs hover:bg-success/15",
      },
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3",
        sm: "h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5",
        xs: "h-7 gap-1.5 px-2.5 text-xs",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4",
        icon: "size-9",
        "icon-xs":
          "size-6 rounded-[calc(var(--radius)-5px)] p-0 has-[>svg]:p-0",
        /** Text in a line of text. */
        inline: "h-auto p-0 text-xs",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot : "button";

  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
