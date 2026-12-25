import type { ReactNode } from "react";
import { CircleAlert, Loader2, TriangleAlert, WifiOff, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const TONES = {
  /** Something is missing, or the user has to do something. */
  warning: {
    Icon: TriangleAlert,
    box: "border-warn/40 bg-warn/10",
    icon: "text-warn",
  },
  /** It failed or stopped. */
  error: {
    Icon: CircleAlert,
    box: "border-destructive/40 bg-destructive/10",
    icon: "text-destructive",
  },
  /** The app waits, and goes on by itself. */
  waiting: {
    Icon: WifiOff,
    box: "bg-muted/40",
    icon: "text-muted-foreground",
  },
  /** Work goes on. */
  busy: {
    Icon: Loader2,
    box: "bg-muted/40",
    icon: "animate-spin text-muted-foreground",
  },
};

type NoteNoticeProps = {
  tone: keyof typeof TONES;
  title: ReactNode;
  description?: string;
  onClose?: () => void;
  /** The buttons. */
  children?: ReactNode;
};

/**
 * Every message about a recording, a transcript or a summary: above the tabs
 * for the recording that runs, in a tab for its content, and at the button that
 * was clicked. The buttons go under the text where the box is narrow.
 */
export function NoteNotice({
  tone,
  title,
  description,
  onClose,
  children,
}: NoteNoticeProps) {
  const { t } = useTranslation();
  const { Icon, box, icon } = TONES[tone];
  return (
    <div
      role={tone === "warning" || tone === "error" ? "alert" : "status"}
      className={cn("@container rounded-lg border text-sm", box)}
    >
      <div className="flex items-start gap-3 px-3 py-2.5">
        <Icon className={cn("mt-0.5 size-4 shrink-0", icon)} aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-2 @md:flex-row @md:items-center @md:gap-3">
          <div className="min-w-0 flex-1 break-words">
            <p className="font-medium">{title}</p>
            {description && (
              // The answer of a provider can be long.
              <p className="line-clamp-6 text-muted-foreground">
                {description}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 empty:hidden">
            {children}
          </div>
        </div>
        {onClose && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="-mr-1 shrink-0 text-muted-foreground"
            aria-label={t("settings.notes.meeting.notice.close")}
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        )}
      </div>
    </div>
  );
}
