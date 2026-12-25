import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

function formatRelativeTime(date: Date, locale: string): string {
  const now = new Date();
  const diffSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });

  if (diffSeconds < 60) {
    return rtf.format(0, "second");
  }

  const diffMins = Math.floor(diffSeconds / 60);
  if (diffMins < 60) {
    return rtf.format(-diffMins, "minute");
  }

  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) {
    return rtf.format(-diffHours, "hour");
  }

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (
    date.getDate() === yesterday.getDate() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getFullYear() === yesterday.getFullYear()
  ) {
    return rtf.format(-1, "day");
  }

  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: date.getFullYear() !== now.getFullYear() ? "numeric" : undefined,
  }).format(date);
}

/**
 * When the note was edited last. A save that starts counts as now. Another
 * note needs another key.
 */
export function EditedTime({
  lastEditDate,
  isSyncing,
}: {
  lastEditDate: Date;
  isSyncing: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [, setTick] = useState(0);
  const [localEditTime, setLocalEditTime] = useState<Date | null>(null);

  // Update relative time every 1 minute
  useEffect(() => {
    const interval = setInterval(() => {
      setTick((t) => t + 1);
    }, 60000);
    return () => clearInterval(interval);
  }, []);

  // Update local edit time when syncing starts (user just edited). A save that
  // goes on when a note opens is of the note before.
  const wasSyncing = useRef(isSyncing);
  useEffect(() => {
    if (isSyncing && !wasSyncing.current) {
      setLocalEditTime(new Date());
    }
    wasSyncing.current = isSyncing;
  }, [isSyncing]);

  return (
    <span className="truncate text-sm text-muted-foreground">
      {t("settings.notes.note.edited", {
        date: formatRelativeTime(
          localEditTime && localEditTime > lastEditDate
            ? localEditTime
            : lastEditDate,
          i18n.language,
        ),
      })}
    </span>
  );
}
