import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { noteDisplayTitle } from "@/notes/title";
import { api } from "@/trpc/react";
import type { AskChat, AskStatus } from "@/types/ask";
import type { AskDraft, AskFieldHandle, AskNote } from "./ask-field";
import { askChatAfterNoteOpen, askChatAtStart } from "./ask-rules";

/** The `chat` of an address that opens with a new chat. */
export const NEW_CHAT = "new";

export type AskPanelSize = "closed" | "open" | "big";

interface AskContextValue {
  /** The one current chat of the panel and the full page. Null: a new chat. */
  chatId: string | null;
  /** The title of the current chat; empty while the chat is loading. */
  title: string;
  /** An answer is being written, or a question is on its way. */
  busy: boolean;
  /** The note of the open page, also after the user removed its chip. */
  openNoteId: string | null;
  /** The note that goes with the next question by itself. */
  note: AskNote | null;
  panel: AskPanelSize;
  draftRef: RefObject<AskDraft>;
  field: RefObject<AskFieldHandle | null>;
  setPanel: (panel: AskPanelSize) => void;
  setChatId: (chatId: string | null) => void;
  removeNote: () => void;
  restoreNote: () => void;
  send: (text: string, tagged?: AskNote[]) => Promise<boolean>;
  stop: () => void;
  regenerate: () => void;
  /** Opens a note from the chat. The chat stays, in the open panel. */
  openNote: (noteId: string) => void;
}

const OFF: AskStatus = { enabled: false, ready: false };
const AskStatusContext = createContext<AskStatus>(OFF);
const AskContext = createContext<AskContextValue | null>(null);
const AskChatContext = createContext<AskChat | null>(null);

export const useAskStatus = () => useContext(AskStatusContext);

/**
 * The current chat, when it is loaded. Apart from useAsk, because it changes
 * many times a second while an answer is written.
 */
export const useAskChat = () => useContext(AskChatContext);

export function useAsk() {
  const value = useContext(AskContext);
  if (!value) throw new Error("useAsk must be used within AskProvider");
  return value;
}

export function AskProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const utils = api.useUtils();
  const [status, setStatus] = useState(OFF);
  api.ask.onStatus.useSubscription(undefined, { onData: setStatus });
  const { enabled } = status;

  const [chatId, setChatId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<AskChat | null>(null);
  const [panel, setPanel] = useState<AskPanelSize>("closed");
  const draftRef = useRef<AskDraft>([]);
  const field = useRef<AskFieldHandle>(null);
  // The chat of an id that is not current any more is not shown.
  const chat = loaded?.id === chatId ? loaded : null;

  const { data: chats } = api.ask.chats.useQuery(undefined, { enabled });
  api.ask.onChatsChanged.useSubscription(undefined, {
    enabled,
    onData: () => void utils.ask.chats.invalidate(),
  });
  api.ask.onChat.useSubscription(
    { chatId: chatId ?? "" },
    {
      enabled: enabled && chatId !== null,
      onData: (event) => {
        if (event.kind === "chat") setLoaded(event.chat);
        else if (event.kind === "answer")
          setLoaded(
            (current) =>
              current && {
                ...current,
                messages: current.messages.map((message) =>
                  message.id === event.id
                    ? {
                        ...message,
                        text: event.text,
                        activity: event.activity,
                      }
                    : message,
                ),
              },
          );
        else setChatId(null);
      },
      // An id that is not the id of a chat.
      onError: () => setChatId(null),
    },
  );

  // On a note page the note is the open one. On the full page of a chat it
  // is the note that the user came from.
  const params = useParams({ strict: false });
  const search = useSearch({ strict: false });
  const openNoteId = params.noteId ?? search.note ?? null;

  const started = useRef(false);
  useEffect(() => {
    if (!chats || started.current) return;
    started.current = true;
    setChatId((current) => current ?? askChatAtStart(chats[0], Date.now()));
  }, [chats]);

  // Only a note page counts as "the user opens a note".
  const lastNoteId = useRef<string | null>(null);
  const pageNoteId = params.noteId;
  const noteOpened = useEffectEvent((noteId: string) => {
    const previous = lastNoteId.current;
    lastNoteId.current = noteId;
    // A chat that is not loaded yet was chosen a moment ago: it stays.
    if (chat)
      setChatId(askChatAfterNoteOpen(chat, previous, noteId, Date.now()));
  });
  useEffect(() => {
    if (pageNoteId) noteOpened(pageNoteId);
  }, [pageNoteId]);

  // The note window gives its chat to this window, with the question that is
  // not sent yet.
  const { chat: broughtChat, draft: broughtDraft } = search;
  useEffect(() => {
    if (!broughtChat) return;
    // In a window that opens now, the last chat must not take its place.
    started.current = true;
    // oxlint-disable-next-line react/set-state-in-effect -- After the effect above, which can start a new chat. The panel gets the focus when the draft is in the field.
    setChatId(broughtChat === NEW_CHAT ? null : broughtChat);
    setPanel((panel) => (panel === "closed" ? "open" : panel));
    if (broughtDraft) {
      draftRef.current = broughtDraft;
      field.current?.load(broughtDraft);
    }
    // Once: "Back" must not bring it again.
    void navigate({
      to: ".",
      search: (search) => ({ ...search, chat: undefined, draft: undefined }),
      replace: true,
    });
  }, [broughtChat, broughtDraft, navigate]);

  // The chip of the open note is there again at each visit of a note. The
  // state changes during render, so that the next question has the new note.
  const [visit, setVisit] = useState({ noteId: openNoteId, included: true });
  if (visit.noteId !== openNoteId)
    setVisit({ noteId: openNoteId, included: true });
  const { data: openNote } = api.notes.getNoteById.useQuery(
    { id: openNoteId ?? "" },
    { enabled: enabled && openNoteId !== null },
  );
  const noteId =
    visit.included && openNote?.id === openNoteId ? openNoteId : null;
  const noteTitle =
    (openNote && noteDisplayTitle(openNote)) ||
    t("settings.notes.untitledTitle");
  // Each save of the note gives a new `openNote`.
  const note = useMemo(
    () => (noteId ? { id: noteId, title: noteTitle } : null),
    [noteId, noteTitle],
  );

  const { mutateAsync: sendQuestion, isPending: isSending } =
    api.ask.send.useMutation();
  const { mutate: stopAnswer } = api.ask.stop.useMutation();
  const { mutate: regenerateAnswer, isPending: isRegenerating } =
    api.ask.regenerate.useMutation();

  const title = chat?.title ?? (chatId ? "" : t("settings.ask.newChat"));
  const busy =
    chat?.messages.at(-1)?.state === "writing" || isSending || isRegenerating;

  // Not a new value for each part of an answer: the app layout reads it.
  const ask = useMemo<AskContextValue>(() => {
    const onError = () => void toast.error(t("errors.generic"));
    return {
      chatId,
      title,
      busy,
      openNoteId,
      note,
      panel,
      draftRef,
      field,
      setPanel,
      setChatId,
      removeNote: () => setVisit({ noteId: openNoteId, included: false }),
      restoreNote: () => setVisit({ noteId: openNoteId, included: true }),
      send: async (text, tagged = []) => {
        const noteIds = [...(note ? [note] : []), ...tagged].map(
          ({ id }) => id,
        );
        try {
          const sent = await sendQuestion({
            chatId,
            text,
            noteIds,
          });
          setChatId(sent.chatId);
          return true;
        } catch {
          onError();
          return false;
        }
      },
      // The button that was clicked goes away, so the focus goes to the field.
      stop: () => {
        if (chatId) stopAnswer({ chatId }, { onError });
        field.current?.focus();
      },
      regenerate: () => {
        if (chatId) regenerateAnswer({ chatId }, { onError });
        field.current?.focus();
      },
      openNote: (noteId) => {
        lastNoteId.current = noteId;
        if (panel === "closed") setPanel("open");
        void navigate({ to: "/notes/$noteId", params: { noteId }, search: {} });
      },
    };
  }, [
    chatId,
    title,
    busy,
    openNoteId,
    note,
    panel,
    navigate,
    regenerateAnswer,
    sendQuestion,
    stopAnswer,
    t,
  ]);

  return (
    <AskStatusContext.Provider value={status}>
      <AskContext.Provider value={ask}>
        <AskChatContext.Provider value={chat}>
          {children}
        </AskChatContext.Provider>
      </AskContext.Provider>
    </AskStatusContext.Provider>
  );
}
