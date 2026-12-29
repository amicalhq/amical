import { useEffect, useLayoutEffect, useRef } from "react";
import { Link } from "@tanstack/react-router";
import { MessageCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { APP_PAGE_ROUTES } from "@/shared/app-routes";
import { useAsk, useAskChat, useAskStatus } from "./ask-context";
import { AskField } from "./ask-field";
import { AskMessage } from "./ask-message";

/** Questions that a click sends. */
function Questions({ texts }: { texts: string[] }) {
  const { send, field } = useAsk();
  return (
    <div className="flex flex-wrap gap-1.5">
      {texts.map((text) => (
        <button
          key={text}
          type="button"
          onClick={() => {
            void send(text);
            field.current?.focus();
          }}
          className="inline-flex min-h-[26px] items-center gap-1.5 rounded-lg border px-2.25 py-0.5 text-left text-xs hover:bg-muted"
        >
          <MessageCircle className="size-3 shrink-0 text-muted-foreground" />
          {text}
        </button>
      ))}
    </div>
  );
}

/** The current chat and its field. The panel and the full page show the same. */
export function AskChat({ variant }: { variant: "dock" | "page" }) {
  const { t } = useTranslation();
  const { ready } = useAskStatus();
  const {
    chatId,
    note,
    busy,
    openNoteId,
    field,
    draftRef,
    send,
    stop,
    regenerate,
    openNote,
    removeNote,
    restoreNote,
  } = useAsk();
  const chat = useAskChat();
  const messages = chat?.messages ?? [];
  const page = variant === "page";

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // The thread follows its end only while the user is at the end.
  const atEnd = useRef(true);
  const toEnd = () => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  // Another chat, or one more message, shows from its end.
  useLayoutEffect(() => {
    atEnd.current = true;
    toEnd();
  }, [chatId, chat?.id, messages.length]);
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) toEnd();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const starters = note
    ? (["noteSummary", "noteActions"] as const)
    : (["recentNotes", "openActions"] as const);

  const suggestions = busy ? [] : (messages.at(-1)?.suggestions ?? []);

  const notReady = (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>{t("settings.ask.thread.notReady")}</span>
      <Link
        to={APP_PAGE_ROUTES.aiModels}
        search={{ tab: "language" }}
        className={cn(
          buttonVariants({ variant: "outline", size: "sm" }),
          "h-7",
        )}
      >
        {t("settings.nav.aiModels.title")}
      </Link>
    </div>
  );

  return (
    <>
      <div
        ref={scrollRef}
        role="log"
        aria-label={t("settings.ask.thread.label")}
        onScroll={(event) => {
          const el = event.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto",
          page
            ? "px-6 pt-5 pb-3 text-sm leading-relaxed"
            : "p-3.5 text-sm leading-relaxed",
        )}
      >
        <div
          ref={contentRef}
          className={cn(
            "flex min-h-full flex-col gap-3",
            page && "mx-auto w-full max-w-[720px]",
          )}
        >
          {/* A chat that is still loading shows nothing, not the start. */}
          {chatId === null && (
            <div className="mt-auto grid gap-2 pb-0.5">
              <b className="text-sm">{t("settings.ask.thread.empty")}</b>
              {ready ? (
                <Questions
                  texts={starters.map((name) =>
                    t(`settings.ask.starters.${name}`),
                  )}
                />
              ) : (
                notReady
              )}
            </div>
          )}
          {messages.map((message, index) => (
            <AskMessage
              key={message.id}
              message={message}
              isLast={index === messages.length - 1}
              busy={busy}
              onRegenerate={regenerate}
              onOpenNote={openNote}
            />
          ))}
          {ready && suggestions.length > 0 && <Questions texts={suggestions} />}
          {chatId !== null && !ready && notReady}
        </div>
      </div>
      <AskField
        ref={field}
        variant={variant}
        busy={busy}
        canSend={ready}
        note={note}
        openNoteId={openNoteId}
        draftRef={draftRef}
        onSend={send}
        onStop={stop}
        onRemoveNote={removeNote}
        onRestoreNote={restoreNote}
      />
    </>
  );
}
