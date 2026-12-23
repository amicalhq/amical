import { useEffect, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatElapsed } from "@/renderer/note-recording/NoteRecordingPanel";

const STEPS = ["transcript", "summary"] as const;
export type SummaryStep = (typeof STEPS)[number];

type ProgressCardProps = {
  step: SummaryStep;
  /** What the step does now, for example the part that is written. */
  title: string;
  /** When the work started; the card shows the time since then. */
  startedAtMs: number;
  /** Ends the summary run. Without it, the card has no Cancel. */
  onCancel?: () => void;
};

/** The work between a recording and its summary, with lines where it comes. */
export function ProgressCard({
  step,
  title,
  startedAtMs,
  onCancel,
}: ProgressCardProps) {
  const { t } = useTranslation();
  const current = STEPS.indexOf(step);
  return (
    <div className="mx-4 mt-2 space-y-6">
      <div className="space-y-3 rounded-lg border p-4">
        <div className="flex min-w-0 items-center gap-2">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
          <p className="min-w-0 flex-1 truncate text-sm font-medium">{title}</p>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {t("settings.notes.meeting.summary.progress.step", {
              step: current + 1,
              steps: STEPS.length,
            })}
            {" · "}
            <Elapsed sinceMs={startedAtMs} />
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("settings.notes.meeting.summary.progress.leave")}
        </p>
        <div className="flex min-w-0 items-center gap-4">
          <ol className="flex min-w-0 flex-1 flex-wrap gap-x-4 gap-y-1 text-xs">
            {STEPS.map((name, index) => (
              <li
                key={name}
                aria-current={index === current ? "step" : undefined}
                className={cn(
                  "flex min-w-0 items-center gap-1.5",
                  index === current
                    ? "font-medium text-foreground"
                    : "text-muted-foreground",
                )}
              >
                <span className="flex size-4 shrink-0 items-center justify-center rounded-full border text-[10px]">
                  {index < current ? <Check className="size-3" /> : index + 1}
                </span>
                <span className="min-w-0 truncate">
                  {t(`settings.notes.meeting.summary.progress.steps.${name}`)}
                </span>
              </li>
            ))}
          </ol>
          {onCancel && (
            <Button variant="outline" size="sm" onClick={onCancel}>
              {t("settings.notes.meeting.summary.cancel")}
            </Button>
          )}
        </div>
      </div>
      <div className="space-y-3" aria-hidden>
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-11/12" />
        <Skeleton className="h-3 w-3/4" />
      </div>
    </div>
  );
}

/** The time since a moment, as 1:05, counted while it shows. */
function Elapsed({ sinceMs }: { sinceMs: number }) {
  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return formatElapsed(Math.max(0, nowMs - sinceMs));
}
