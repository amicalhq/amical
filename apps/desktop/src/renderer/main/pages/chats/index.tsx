import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  FileText,
  MessagesSquare,
  MoreHorizontal,
  NotebookText,
  Pencil,
  Search,
  SquarePen,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useNow } from "@/hooks/useNow";
import { api } from "@/trpc/react";
import type { AskChatSummary } from "@/types/ask";
import { useAsk, useAskStatus } from "../../components/ask/ask-context";
import { askChatGroup, formatAskAge } from "../../components/ask/ask-rules";

// The search text and the place in the list at the time a chat opened, for
// the visit of the page that it opened from. Back returns to that visit.
let kept: { visit?: string; search: string; scrollTop: number } | null = null;

function RenameInput({
  title,
  onDone,
}: {
  title: string;
  /** Null: the title stays. */
  onDone: (title: string | null) => void;
}) {
  const { t } = useTranslation();
  // The field goes away after Enter or Escape, and that can blur it.
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  return (
    <input
      autoFocus
      defaultValue={title}
      maxLength={120}
      aria-label={t("settings.ask.chats.titleLabel")}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") finish(event.currentTarget.value);
        else if (event.key === "Escape") finish(null);
      }}
      className="-my-px -ml-[5px] h-[22px] w-full rounded-[5px] border border-brand bg-background px-[5px] text-[13.5px] font-medium outline-none"
    />
  );
}

function ChatRow({
  chat,
  onOpen,
  onDelete,
}: {
  chat: AskChatSummary;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [renaming, setRenaming] = useState(false);
  const renameNext = useRef(false);
  const now = useNow();
  const rename = api.ask.rename.useMutation({
    onError: () => void toast.error(t("errors.generic")),
  });
  const untitled = t("settings.notes.untitledTitle");
  const [first, ...more] = chat.notes.map((note) => note.title || untitled);

  const noteLine = (
    <span className="mt-0.5 flex items-center gap-[5px] text-xs text-muted-foreground">
      {first === undefined ? (
        <>
          <NotebookText className="size-3 shrink-0" />
          <span className="truncate">{t("settings.ask.chats.allNotes")}</span>
        </>
      ) : (
        <>
          <FileText className="size-3 shrink-0" />
          <span className="truncate">{first}</span>
          {more.length > 0 && (
            <span
              title={more.join(", ")}
              className="shrink-0 rounded-[5px] bg-muted px-[5px] text-[11px] leading-4 group-hover:bg-foreground/15"
            >
              +{more.length}
            </span>
          )}
        </>
      )}
    </span>
  );

  return (
    <div className="group relative rounded-[10px] focus-within:bg-muted/60 hover:bg-muted/60">
      {renaming ? (
        <div className="px-3 py-2">
          <RenameInput
            title={chat.title}
            onDone={(value) => {
              setRenaming(false);
              const title = value?.trim();
              if (title && title !== chat.title)
                rename.mutate({ chatId: chat.id, title });
            }}
          />
          {noteLine}
        </div>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          className="block w-full rounded-[10px] px-3 py-2 text-left"
        >
          <span className="flex items-baseline gap-2">
            <span
              className="min-w-0 flex-1 truncate text-sm font-medium"
              title={chat.title}
            >
              {chat.title}
            </span>
            <time className="shrink-0 text-xs text-muted-foreground tabular-nums group-focus-within:invisible group-hover:invisible group-has-data-[state=open]:invisible">
              {formatAskAge(chat.lastQuestionAtMs, now, i18n.language)}
            </time>
          </span>
          {noteLine}
        </button>
      )}
      {!renaming && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t("settings.ask.chats.actions", {
                title: chat.title,
              })}
              className="absolute top-[7px] right-2 grid size-6 place-items-center rounded-md text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-foreground/10 hover:text-foreground data-[state=open]:opacity-100"
            >
              <MoreHorizontal className="size-[15px]" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            onCloseAutoFocus={(event) => {
              // The focus goes to the title field or to the dialog. The menu
              // holds the focus until now, so the title field comes only now.
              event.preventDefault();
              setRenaming(renameNext.current);
              renameNext.current = false;
            }}
          >
            <DropdownMenuItem
              onSelect={() => {
                renameNext.current = true;
              }}
            >
              <Pencil />
              {t("settings.ask.chats.rename")}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={onDelete}>
              <Trash2 />
              {t("settings.ask.chats.delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

export default function ChatsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { enabled } = useAskStatus();
  const { setChatId } = useAsk();
  const visit = useLocation({ select: (location) => location.state.__TSR_key });
  const [back] = useState(() => (kept && kept.visit === visit ? kept : null));
  const [search, setSearch] = useState(back?.search ?? "");
  const [deleting, setDeleting] = useState<AskChatSummary | null>(null);
  const now = useNow();
  const { data: chats } = api.ask.chats.useQuery(undefined, { enabled });
  const deleteChat = api.ask.delete.useMutation({
    onError: () => void toast.error(t("errors.generic")),
  });

  const rootRef = useRef<HTMLDivElement>(null);
  const scroller = () =>
    rootRef.current?.closest<HTMLElement>("[data-page-scroll]");
  const loaded = chats !== undefined;
  const restorePlace = useEffectEvent(() => {
    const el = scroller();
    if (el && back) el.scrollTop = back.scrollTop;
  });
  // Once, when the rows are there.
  useLayoutEffect(() => {
    if (loaded) restorePlace();
  }, [loaded]);
  const keepPlace = () => {
    kept = { visit, search, scrollTop: scroller()?.scrollTop ?? 0 };
  };

  if (!enabled || !chats) return null;

  const query = search.trim().toLowerCase();
  const hits = chats.filter(
    (chat) =>
      chat.title.toLowerCase().includes(query) ||
      chat.notes.some((note) => note.title.toLowerCase().includes(query)),
  );

  return (
    <div ref={rootRef}>
      <div className="mb-8 flex items-center justify-between gap-3">
        <h1 className="min-w-0 truncate text-xl font-bold">
          {t("settings.nav.chats.title")}
        </h1>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            keepPlace();
            setChatId(null);
            void navigate({ to: "/chats/new" });
          }}
        >
          <SquarePen />
          {t("settings.ask.newChat")}
        </Button>
      </div>

      {chats.length > 0 && (
        <div className="relative mb-3 max-w-sm">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            maxLength={200}
            placeholder={t("settings.ask.chats.search")}
            aria-label={t("settings.ask.chats.search")}
            className="pl-10"
          />
        </div>
      )}

      {hits.map((chat, index) => {
        const group = askChatGroup(chat.lastQuestionAtMs, now);
        const above = hits[index - 1];
        const label =
          !above || group !== askChatGroup(above.lastQuestionAtMs, now);
        return (
          <div key={chat.id}>
            {label && (
              <div className="px-3 pt-3.5 pb-1 text-xs font-semibold text-muted-foreground">
                {t(`settings.ask.chats.groups.${group}`)}
              </div>
            )}
            <ChatRow
              chat={chat}
              onOpen={() => {
                keepPlace();
                void navigate({
                  to: "/chats/$chatId",
                  params: { chatId: chat.id },
                });
              }}
              onDelete={() => setDeleting(chat)}
            />
          </div>
        );
      })}

      {chats.length === 0 ? (
        <div className="rounded-[10px] border border-dashed px-4 py-8 text-center text-[13px] text-muted-foreground">
          <MessagesSquare className="mx-auto size-6" />
          <b className="mt-2 mb-0.5 block text-sm text-foreground">
            {t("settings.ask.chats.empty.title")}
          </b>
          {t("settings.ask.chats.empty.description")}
        </div>
      ) : (
        hits.length === 0 && (
          <div className="px-4 py-7 text-center text-[13px] text-muted-foreground">
            <b className="mb-0.5 block text-sm text-foreground">
              {t("settings.ask.chats.noResults.title")}
            </b>
            {t("settings.ask.chats.noResults.description")}
          </div>
        )
      )}

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.ask.chats.deleteDialog.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.ask.chats.deleteDialog.description", {
                title: deleting?.title,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t("settings.ask.chats.deleteDialog.cancel")}
            </AlertDialogCancel>
            <Button
              variant="destructive"
              onClick={() => {
                if (deleting) deleteChat.mutate({ chatId: deleting.id });
                setDeleting(null);
              }}
            >
              {t("settings.ask.chats.deleteDialog.confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
