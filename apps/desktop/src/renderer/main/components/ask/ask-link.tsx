import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

/**
 * A link that shows its full address before it opens. A model writes the
 * link, and the text of a note can make it write one that gives away other
 * notes.
 */
export function AskLink({
  url,
  className,
  children,
}: {
  url: string;
  className: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger
        render={<button type="button" title={url} className={className} />}
      >
        {children}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("settings.ask.linkDialog.title")}
          </AlertDialogTitle>
          <AlertDialogDescription className="max-h-60 overflow-y-auto [overflow-wrap:anywhere]">
            {url}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>
            {t("settings.ask.linkDialog.cancel")}
          </AlertDialogCancel>
          {/* The main process opens a new window in the browser. */}
          <AlertDialogAction
            onClick={() => {
              window.open(url);
              setOpen(false);
            }}
          >
            {t("settings.ask.linkDialog.open")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
