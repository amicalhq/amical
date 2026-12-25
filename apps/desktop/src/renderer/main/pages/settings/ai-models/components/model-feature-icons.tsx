import {
  Award,
  Bolt,
  CaseSensitive,
  Cloud,
  Cpu,
  Crosshair,
  Gauge,
  Languages,
  type LucideIcon,
  MemoryStick,
  Rabbit,
  Rocket,
  Scale,
  Timer,
  Zap,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { ModelFeatureIcon } from "@/constants/models";

// Import these icons directly. Do not use DynamicIcon from
// "lucide-react/dynamic": it makes the build put each of the ~1,700 lucide icons
// in its own file. The main window then loads all of them when it opens, because
// remote-config-surfaces.tsx imports the full set. On Linux that is more than the
// default limit of 1,024 open files per process, and the window stays blank.
const FEATURE_ICONS: Record<ModelFeatureIcon, LucideIcon> = {
  award: Award,
  bolt: Bolt,
  "case-sensitive": CaseSensitive,
  cloud: Cloud,
  cpu: Cpu,
  crosshair: Crosshair,
  gauge: Gauge,
  languages: Languages,
  "memory-stick": MemoryStick,
  rabbit: Rabbit,
  rocket: Rocket,
  scale: Scale,
  timer: Timer,
  zap: Zap,
};

/** Feature icons with tooltips for a model table row. Needs a TooltipProvider. */
export function ModelFeatureIcons({
  features,
}: {
  features: { icon: ModelFeatureIcon; tooltip: string }[];
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {features.map((feature, featureIndex) => {
        const Icon = FEATURE_ICONS[feature.icon];
        return (
          <Tooltip key={featureIndex}>
            <TooltipTrigger asChild>
              <div className="p-2 rounded-md bg-muted hover:bg-muted/80 cursor-help transition-colors">
                <Icon className="w-4 h-4" />
              </div>
            </TooltipTrigger>
            <TooltipContent>
              <p>{feature.tooltip}</p>
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}
