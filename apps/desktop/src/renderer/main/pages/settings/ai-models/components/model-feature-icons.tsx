import type { ComponentProps } from "react";
import { DynamicIcon } from "lucide-react/dynamic";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/** Feature icons with tooltips for a model table row. Needs a TooltipProvider. */
export function ModelFeatureIcons({
  features,
}: {
  features: { icon: string; tooltip: string }[];
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {features.map((feature, featureIndex) => (
        <Tooltip key={featureIndex}>
          <TooltipTrigger asChild>
            <div className="p-2 rounded-md bg-muted hover:bg-muted/80 cursor-help transition-colors">
              <DynamicIcon
                name={
                  feature.icon as ComponentProps<typeof DynamicIcon>["name"]
                }
                className="w-4 h-4"
              />
            </div>
          </TooltipTrigger>
          <TooltipContent>
            <p>{feature.tooltip}</p>
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}
