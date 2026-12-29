import { useState } from "react";
import { Check, History, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useNow } from "@/hooks/useNow";
import { api } from "@/trpc/react";
import { useAsk } from "./ask-context";
import { formatAskAge } from "./ask-rules";

export const DOCK_BUTTON =
  "grid size-[30px] shrink-0 place-items-center rounded-lg hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent aria-expanded:bg-muted";

// The dark box is lighter than the page, so its inner lines are lighter too.
export const DOCK_COLORS =
  "dark:[--background:#202020] dark:[--border:#3a3a3a] dark:[--muted:#303030]";

/** The menu of the panel with every chat, newest first, and a search field. */
export function AskHistory() {
  const { t, i18n } = useTranslation();
  const { chatId, busy, setChatId, field } = useAsk();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const { data: chats = [] } = api.ask.chats.useQuery();
  const query = search.trim().toLowerCase();
  const hits = chats.filter((chat) => chat.title.toLowerCase().includes(query));
  const now = useNow();

  return (
    <Popover
      open={open && !busy}
      onOpenChange={(next) => {
        setOpen(next);
        setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={busy}
          aria-label={t("settings.ask.history")}
          title={t("settings.ask.history")}
          className={DOCK_BUTTON}
        >
          <History className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={6}
        // The focus goes to the field of the panel, not back to the button.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          field.current?.focus();
        }}
        className={`flex max-h-[min(420px,var(--radix-popover-content-available-height))] w-[440px] max-w-[calc(100vw-2rem)] flex-col rounded-[10px] bg-background p-1 shadow-lg ${DOCK_COLORS}`}
      >
        <label className="mx-0.5 mt-0.5 mb-1 flex h-[30px] shrink-0 items-center gap-1.5 rounded-[7px] bg-muted px-2 focus-within:ring-2 focus-within:ring-ring">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            maxLength={200}
            placeholder={t("settings.ask.chats.search")}
            aria-label={t("settings.ask.chats.search")}
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
          />
        </label>
        <div className="min-h-0 overflow-y-auto">
          {hits.map((chat) => (
            <button
              key={chat.id}
              type="button"
              aria-current={chat.id === chatId ? "true" : undefined}
              onClick={() => {
                setChatId(chat.id);
                setOpen(false);
              }}
              className="flex min-h-[34px] w-full items-center gap-[9px] rounded-md px-2 py-1 text-left text-[13px] font-medium hover:bg-muted"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate">{chat.title}</span>
                <small className="block text-xs font-normal text-muted-foreground">
                  {formatAskAge(chat.lastQuestionAtMs, now, i18n.language)}
                </small>
              </span>
              {chat.id === chatId && (
                <Check className="size-3.5 shrink-0 text-muted-foreground" />
              )}
            </button>
          ))}
          {hits.length === 0 && (
            <div className="p-2 text-[12.5px] text-muted-foreground">
              {t(
                chats.length
                  ? "settings.ask.historyNoResults"
                  : "settings.ask.historyEmpty",
              )}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
