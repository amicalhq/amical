import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  ChevronDown,
  Maximize2,
  Minimize2,
  PanelTop,
  Sparkles,
  SquarePen,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { AskChat } from "./ask-chat";
import {
  NEW_CHAT,
  useAsk,
  useAskStatus,
  type AskPanelSize,
} from "./ask-context";
import { AskHistory, DOCK_BUTTON, DOCK_COLORS } from "./ask-history";

// A page with less room sets --ask-dock-max for the open box.
const SIZES = {
  closed: {
    box: "h-11 w-[min(600px,calc(100%-24px))]",
    pagePadding: "pb-23",
  },
  open: {
    box: "h-[min(440px,var(--ask-dock-max,66%))] w-[min(620px,calc(100%-24px))]",
    pagePadding: "pb-120",
  },
  big: {
    box: "h-[min(660px,var(--ask-dock-max,84%))] w-[min(820px,calc(100%-24px))]",
    pagePadding: "pb-175",
  },
} satisfies Record<AskPanelSize, unknown>;

/**
 * The class for the space below a note, so that its end can scroll free of the box. Null
 * where Ask does not show: on the other pages, and when it is off.
 */
export function useAskDockPadding(): string | null {
  const { enabled } = useAskStatus();
  const { panel } = useAsk();
  const { noteId } = useParams({ strict: false });
  return enabled && noteId ? SIZES[panel].pagePadding : null;
}

function DockAction({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={DOCK_BUTTON}
    >
      {children}
    </button>
  );
}

/**
 * Ask in a note: one box at the bottom of the page. Closed, it is a field.
 * Open, it grows in place into the chat panel.
 */
export function AskDock() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const shown = useAskDockPadding() !== null;
  const { title, chatId, busy, panel, setPanel, setChatId, field, openNoteId } =
    useAsk();
  const closedRef = useRef<HTMLButtonElement>(null);
  const open = panel !== "closed";

  // The focus goes to the field when the panel opens, and back when it closes.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (open) field.current?.focus();
    else closedRef.current?.focus();
  }, [open, field]);

  if (!shown) return null;

  const onKeyDown = (event: KeyboardEvent) => {
    // A menu that was open has taken the key already. While the user composes
    // a Japanese or Chinese word, the key is for the input method.
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing
    )
      return;
    setPanel("closed");
  };

  return (
    <>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[84px] bg-linear-to-b from-transparent to-background to-72%" />
      <section
        aria-label={t("settings.ask.label")}
        onKeyDown={open ? onKeyDown : undefined}
        className={cn(
          "absolute bottom-4 left-1/2 z-[2] flex -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-foreground/15 bg-background transition-all duration-240 ease-out motion-reduce:transition-none",
          DOCK_COLORS,
          SIZES[panel].box,
          open
            ? "[container-type:size] shadow-xl dark:shadow-black/60"
            : "shadow-md hover:border-foreground/35 dark:shadow-black/40",
        )}
      >
        {open ? (
          <div className="flex min-h-0 flex-1 animate-in flex-col duration-150 fade-in motion-reduce:animate-none">
            <div className="flex h-11 shrink-0 items-center gap-0.5 border-b pr-1.5 pl-3.5">
              <span className="mr-1.5 flex min-w-0 flex-1 items-center gap-2">
                <Sparkles className="size-4 shrink-0" />
                <b className="truncate text-sm" title={title}>
                  {title}
                </b>
              </span>
              <AskHistory />
              <DockAction
                label={t("settings.ask.newChat")}
                disabled={busy}
                onClick={() => {
                  setChatId(null);
                  field.current?.focus();
                }}
              >
                <SquarePen className="size-4" />
              </DockAction>
              <DockAction
                label={t(
                  panel === "big"
                    ? "settings.ask.makeSmaller"
                    : "settings.ask.makeBigger",
                )}
                onClick={() => setPanel(panel === "big" ? "open" : "big")}
              >
                {panel === "big" ? (
                  <Minimize2 className="size-4" />
                ) : (
                  <Maximize2 className="size-4" />
                )}
              </DockAction>
              <DockAction
                label={t("settings.ask.openFullPage")}
                onClick={() => {
                  // The full page keeps the note that the user came from.
                  const search = { note: openNoteId ?? undefined };
                  void navigate(
                    chatId
                      ? { to: "/chats/$chatId", params: { chatId }, search }
                      : {
                          to: "/chats/new",
                          search: { ...search, chat: NEW_CHAT },
                        },
                  );
                }}
              >
                <PanelTop className="size-4" />
              </DockAction>
              <DockAction
                label={t("settings.ask.close")}
                onClick={() => setPanel("closed")}
              >
                <ChevronDown className="size-4" />
              </DockAction>
            </div>
            <AskChat variant="dock" />
          </div>
        ) : (
          <button
            ref={closedRef}
            type="button"
            onClick={() => setPanel("open")}
            className="flex size-full animate-in cursor-text items-center gap-2 rounded-xl px-3 text-left text-muted-foreground duration-150 fade-in -outline-offset-3 motion-reduce:animate-none"
          >
            <Sparkles className="size-4 shrink-0" />
            <span className="truncate">{t("settings.ask.closedField")}</span>
          </button>
        )}
      </section>
    </>
  );
}
