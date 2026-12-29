import * as React from "react";
import * as ProgressPrimitive from "@radix-ui/react-progress";

import { cn } from "@/lib/utils";

const INDICATOR_VARIANTS = {
  default: "bg-primary",
  warning: "bg-warning",
  destructive: "bg-destructive",
};

function Progress({
  className,
  value,
  variant = "default",
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root> & {
  variant?: keyof typeof INDICATOR_VARIANTS;
}) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={value}
      className={cn(
        "bg-primary/20 relative h-2 w-full overflow-hidden rounded-full",
        className,
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className={cn(
          "h-full w-full flex-1 translate-x-(--progress-offset) transition-all",
          INDICATOR_VARIANTS[variant],
        )}
        style={
          {
            "--progress-offset": `${(value || 0) - 100}%`,
          } as React.CSSProperties
        }
      />
    </ProgressPrimitive.Root>
  );
}

export { Progress };
