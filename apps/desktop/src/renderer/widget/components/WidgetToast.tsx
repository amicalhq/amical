import React, { useEffect, useRef, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import type {
  LocalizedText,
  WidgetNotificationAction,
  WidgetNotificationTone,
} from "@/types/widget-notification";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useTranslation } from "react-i18next";
import { setPassThroughReason } from "../pass-through";

interface WidgetToastProps {
  title: LocalizedText;
  description?: LocalizedText;
  subDescription?: LocalizedText;
  tone?: WidgetNotificationTone;
  /** Before the title. */
  icon?: ReactNode;
  traceId?: string;
  primaryAction?: WidgetNotificationAction;
  secondaryAction?: WidgetNotificationAction;
  onActionClick: (action: WidgetNotificationAction) => void;
  /** Writes text to the clipboard (from the main process: the widget window
   * never has focus, so navigator.clipboard fails here). */
  onCopy?: (text: string) => void;
  onDismiss: () => void;
}

export const WidgetToast: React.FC<WidgetToastProps> = ({
  title,
  description,
  subDescription,
  tone = "error",
  icon,
  traceId,
  primaryAction,
  secondaryAction,
  onActionClick,
  onCopy,
  onDismiss,
}) => {
  const { t } = useTranslation();

  // The window takes clicks only while the pointer is on a toast, so the rest
  // of the window area stays click-through. A toast that closes under the
  // pointer gives the clicks back.
  const hoveredRef = useRef(false);
  const setHovered = (hovered: boolean) => {
    hoveredRef.current = hovered;
    setPassThroughReason("toast", hovered);
  };
  useEffect(
    () => () => {
      if (hoveredRef.current) setPassThroughReason("toast", false);
    },
    [],
  );

  const resolveText = (value: LocalizedText) => {
    if (typeof value === "string") return value;
    return t(value.key, value.params);
  };

  return (
    <Card
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="relative min-w-[300px] gap-3 py-4 shadow-lg"
    >
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t("widget.notifications.dismiss")}
        className="text-muted-foreground hover:text-foreground absolute top-1 right-1 flex size-8 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
      >
        <XIcon className="size-4" />
      </button>
      <CardHeader className="gap-1 px-4 py-0 text-center">
        <CardTitle
          className={`text-sm ${tone === "error" ? "text-destructive" : ""} ${icon ? "flex items-start justify-center gap-2 px-5 text-left" : ""}`}
        >
          {icon}
          {resolveText(title)}
        </CardTitle>
        {description && (
          <CardDescription className="text-xs">
            {resolveText(description)}
          </CardDescription>
        )}
        {subDescription && (
          <p className="text-muted-foreground text-xs wrap-anywhere">
            {resolveText(subDescription)}
          </p>
        )}
      </CardHeader>

      {(primaryAction || secondaryAction || traceId) && (
        <CardFooter className="flex-col items-center gap-2 px-4 py-0">
          <div className="flex gap-2">
            {secondaryAction && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onActionClick(secondaryAction)}
              >
                {secondaryAction.icon === "discord" && (
                  <img
                    src="assets/discord-icon.svg"
                    alt={t("widget.notifications.discordAlt")}
                    className="size-3.5"
                  />
                )}
                {resolveText(secondaryAction.label)}
              </Button>
            )}
            {primaryAction && (
              <Button
                variant="default"
                size="sm"
                className="flex-1"
                onClick={() => onActionClick(primaryAction)}
              >
                {primaryAction.icon === "discord" && (
                  <img
                    src="assets/discord-icon.svg"
                    alt={t("widget.notifications.discordAlt")}
                    className="size-3.5"
                  />
                )}
                {resolveText(primaryAction.label)}
              </Button>
            )}
          </div>
          {traceId && (
            <button
              onClick={() => onCopy?.(traceId)}
              className="text-muted-foreground hover:text-foreground text-xs"
            >
              {t("widget.notifications.copyErrorId")}
            </button>
          )}
        </CardFooter>
      )}
    </Card>
  );
};
