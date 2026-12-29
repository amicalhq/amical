import { memo, useEffect, useState, type ReactNode } from "react";
import { Check, Copy, Globe, RotateCcw, Square } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { BILLING_RETURN_PATH } from "@/constants/web-app";
import { APP_SETTINGS } from "@/renderer/main/pages/notes/components/settings-pages";
import { api } from "@/trpc/react";
import type {
  AskError,
  AskErrorCode,
  AskMessage as Message,
  AskNoteRef,
  AskSourceRef,
} from "@/types/ask";
import { isWebAddress } from "@/utils/web-address";
import { AskLink } from "./ask-link";

const META_BUTTON =
  "grid h-6 w-[26px] shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent";

// The app has no styles for rendered Markdown, so the answer sets its own.
const ANSWER_TEXT =
  "[overflow-wrap:anywhere] [&_blockquote]:mb-1.5 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:text-xs [&_h1]:mt-3 [&_h1]:mb-1 [&_h1]:font-semibold [&_h2]:mt-3 [&_h2]:mb-1 [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:font-semibold [&_li]:mb-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-1.5 [&_pre]:mb-1.5 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:mb-1.5 [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_ul]:list-disc [&_ul]:pl-5";

/** A note reference with the title that the app shows for it. */
function useNoteTitle() {
  const { t } = useTranslation();
  return (note: AskNoteRef) => note.title || t("settings.notes.untitledTitle");
}

/** Opens the note. A deleted note keeps its name, and opens nothing. */
function NoteLink({
  note,
  onOpenNote,
  className,
  children,
}: {
  note: AskNoteRef;
  onOpenNote: (noteId: string) => void;
  className: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  if (!note.exists) return <span className={className}>{children}</span>;
  return (
    <button
      type="button"
      title={t("settings.ask.message.openNote")}
      onClick={() => onOpenNote(note.id)}
      className={`${className} hover:bg-muted hover:text-foreground`}
    >
      {children}
    </button>
  );
}

function titleHue(title: string) {
  let hue = 0;
  for (let i = 0; i < title.length; i++)
    hue = (hue * 31 + title.charCodeAt(i)) % 360;
  return hue;
}

function NoteSquare({ title }: { title: string }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-4 shrink-0 place-items-center rounded text-2xs leading-none font-semibold text-white"
      // oxlint-disable-next-line shadcn/no-inline-styles -- Each title gives its own hue.
      style={{ backgroundColor: `hsl(${titleHue(title)} 42% 42%)` }}
    >
      {[...title][0]?.toUpperCase()}
    </span>
  );
}

function Sources({
  sources,
  onOpenNote,
}: {
  sources: AskSourceRef[];
  onOpenNote: (noteId: string) => void;
}) {
  const { t } = useTranslation();
  const titleOf = useNoteTitle();
  const [open, setOpen] = useState(false);
  const toggleClass =
    "ml-1 inline-flex h-6 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground";

  const keyOf = (source: AskSourceRef) =>
    "url" in source ? source.url : source.id;
  const iconOf = (source: AskSourceRef) =>
    "url" in source ? (
      <Globe className="size-4 shrink-0 bg-background" />
    ) : (
      <NoteSquare title={titleOf(source)} />
    );
  const link = (source: AskSourceRef, className: string) => {
    const label = (
      <>
        {iconOf(source)}
        <span className="min-w-0 truncate">
          {"url" in source ? source.title : titleOf(source)}
        </span>
      </>
    );
    return "url" in source ? (
      <AskLink
        key={keyOf(source)}
        url={source.url}
        className={`${className} hover:bg-muted hover:text-foreground`}
      >
        {label}
      </AskLink>
    ) : (
      <NoteLink
        key={keyOf(source)}
        note={source}
        onOpenNote={onOpenNote}
        className={className}
      >
        {label}
      </NoteLink>
    );
  };

  if (sources.length === 0) return null;
  if (sources.length === 1) return link(sources[0], toggleClass);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={`${toggleClass} hover:bg-muted hover:text-foreground`}
      >
        <span className="flex">
          {sources.slice(0, 3).map((source) => (
            <span
              key={keyOf(source)}
              className="rounded ring-2 ring-background not-first:-ml-[5px]"
            >
              {iconOf(source)}
            </span>
          ))}
        </span>
        {t("settings.ask.message.sources", { count: sources.length })}
      </button>
      {open && (
        <div className="mt-1.5 grid basis-full rounded-lg border p-1">
          {sources.map((source) =>
            link(
              source,
              "flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs font-medium",
            ),
          )}
        </div>
      )}
    </>
  );
}

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      aria-label={t("settings.ask.message.copy")}
      title={t(
        copied ? "settings.ask.message.copied" : "settings.ask.message.copy",
      )}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => setCopied(true))
      }
      className={META_BUTTON}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  );
}

// Outside the component: a new object would close the dialog of a link at each
// new piece of the answer.
const MARKDOWN_COMPONENTS: Components = {
  a: ({ href, children }) =>
    href && isWebAddress(href) ? (
      <AskLink
        url={href}
        className="cursor-pointer text-left underline underline-offset-2"
      >
        {children}
      </AskLink>
    ) : (
      <>{children}</>
    ),
};

// Memo: while one answer is written, the others are not parsed again.
const AnswerText = memo(function AnswerText({ text }: { text: string }) {
  return (
    <div className={ANSWER_TEXT}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        disallowedElements={["img"]}
        components={MARKDOWN_COMPONENTS}
      >
        {text}
      </Markdown>
    </div>
  );
});

/** The page of the user's plan, for the daily limit of Amical Cloud. */
function PlansButton() {
  const { t } = useTranslation();
  const openWebSession = api.auth.openWebSession.useMutation({
    onError: () => void toast.error(t("errors.generic")),
  });
  return (
    <button
      type="button"
      disabled={openWebSession.isPending}
      onClick={() =>
        openWebSession.mutate({
          returnPath: `${BILLING_RETURN_PATH}?from=desktop_ask`,
        })
      }
      className="font-medium underline underline-offset-2"
    >
      {t("settings.ask.message.plans")}
    </button>
  );
}

function AnswerError({
  error: { code, localizedMessage },
  onTryAgain,
}: {
  error: AskError;
  onTryAgain?: () => void;
}) {
  const { t, i18n } = useTranslation();
  // The server wrote its text once, in the language of that moment.
  const text =
    localizedMessage?.locale === i18n.language
      ? localizedMessage.message
      : t(`settings.ask.errors.${code as AskErrorCode}`, {
          defaultValue: t("settings.ask.errors.failed"),
        });
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2">
      <span className="text-destructive">{text}</span>
      {(code === "too_long" || code === "cut_short") && (
        // Ask uses the default language model, which is chosen there.
        <Link
          {...APP_SETTINGS.selectLanguageModel.link}
          className="font-medium underline underline-offset-2"
        >
          {t(APP_SETTINGS.selectLanguageModel.label)}
        </Link>
      )}
      {code === "QUOTA_EXCEEDED" ? (
        <PlansButton />
      ) : (
        onTryAgain && (
          <button
            type="button"
            onClick={onTryAgain}
            className="font-medium underline underline-offset-2"
          >
            {t("settings.ask.message.tryAgain")}
          </button>
        )
      )}
    </div>
  );
}

interface AskMessageProps {
  message: Message;
  /** The newest message of the chat: only this one can get a new answer. */
  isLast: boolean;
  /** An answer is being written in this chat. */
  busy: boolean;
  onRegenerate: () => void;
  onOpenNote: (noteId: string) => void;
}

// Memo: each part of an answer renders the chat again.
export const AskMessage = memo(function AskMessage({
  message,
  isLast,
  busy,
  onRegenerate,
  onOpenNote,
}: AskMessageProps) {
  const { t } = useTranslation();
  const titleOf = useNoteTitle();

  if (message.role === "user") {
    const { notes } = message;
    return (
      <div className="flex flex-col items-end gap-1">
        <div className="max-w-[88%] rounded-xl rounded-br-sm bg-muted px-3 py-1.75 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {message.text}
        </div>
        {notes.length > 0 && (
          <div className="flex max-w-[88%] flex-wrap justify-end gap-1">
            {notes.map((note) => (
              <NoteLink
                key={note.id}
                note={note}
                onOpenNote={onOpenNote}
                className="max-w-full truncate rounded-md border px-1.5 text-xs leading-5 text-muted-foreground"
              >
                @{titleOf(note)}
              </NoteLink>
            ))}
          </div>
        )}
      </div>
    );
  }

  const { state, text, activity } = message;
  return (
    <div>
      {text && <AnswerText text={text} />}
      {state === "writing" && (activity || !text) && (
        <div role="status" className="text-muted-foreground">
          {activity
            ? t("settings.ask.thread.searching", { name: activity })
            : t("settings.ask.thread.thinking")}
        </div>
      )}
      {state === "stopped" && (
        <div
          role="status"
          className="flex items-center gap-1.75 text-muted-foreground"
        >
          <Square className="size-3.5" />
          <span>{t("settings.ask.thread.stopped")}</span>
        </div>
      )}
      {message.error && (
        <AnswerError
          error={message.error}
          onTryAgain={isLast ? onRegenerate : undefined}
        />
      )}
      {state !== "writing" && (text || state !== "failed") && (
        <div className="mt-0.5 -ml-1.5 flex flex-wrap items-center gap-0.5">
          {text && <CopyButton text={text} />}
          {isLast && state !== "failed" && (
            <button
              type="button"
              aria-label={t("settings.ask.message.regenerate")}
              title={t("settings.ask.message.regenerate")}
              onClick={onRegenerate}
              disabled={busy}
              className={META_BUTTON}
            >
              <RotateCcw className="size-3.5" />
            </button>
          )}
          <Sources sources={message.sources} onOpenNote={onOpenNote} />
        </div>
      )}
    </div>
  );
});
