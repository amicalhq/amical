// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const DAY_MS = 24 * 60 * 60 * 1000;
const CHAT = {
  id: "chat-1",
  title: "Old chat",
  lastQuestionAtMs: Date.now() - DAY_MS,
  messages: [],
};

const mocks = vi.hoisted(() => ({
  params: {} as { noteId?: string },
  search: {} as { chat?: string },
  navigate: vi.fn(),
  status: undefined as ((status: unknown) => void) | undefined,
  chat: undefined as ((event: unknown) => void) | undefined,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useParams: () => mocks.params,
  useSearch: () => mocks.search,
}));
vi.mock("react-i18next", () => {
  const translation = { t: (key: string) => key };
  return { useTranslation: () => translation };
});
vi.mock("@/trpc/react", () => {
  type Options = { onData: (data: unknown) => void };
  const chats = { data: [] };
  const mutation = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false };
  const useMutation = () => mutation;
  return {
    api: {
      useUtils: () => ({}),
      notes: { getNoteById: { useQuery: () => ({ data: undefined }) } },
      ask: {
        onStatus: {
          useSubscription: (_input: unknown, { onData }: Options) => {
            mocks.status = onData;
          },
        },
        onChat: {
          useSubscription: (_input: unknown, { onData }: Options) => {
            mocks.chat = onData;
          },
        },
        onChatsChanged: { useSubscription: () => {} },
        chats: { useQuery: () => chats },
        send: { useMutation },
        stop: { useMutation },
        regenerate: { useMutation },
      },
    },
  };
});

import {
  AskProvider,
  useAsk,
} from "@/renderer/main/components/ask/ask-context";

/** The app with an open chat whose last question was a day ago. */
function openWithOldChat() {
  const { result, rerender } = renderHook(useAsk, { wrapper: AskProvider });
  act(() => mocks.status!({ enabled: true, ready: true }));
  act(() => result.current.setChatId(CHAT.id));
  act(() => mocks.chat!({ kind: "chat", chat: CHAT }));
  return { result, rerender };
}

beforeEach(() => {
  mocks.params = {};
  mocks.search = {};
});
afterEach(cleanup);

it("starts a new chat when the user opens another note much later", () => {
  mocks.params = { noteId: "note-1" };
  const { result, rerender } = openWithOldChat();
  mocks.params = { noteId: "note-2" };
  rerender();
  expect(result.current.chatId).toBeNull();
});

it("keeps the chat that the note window gives, also an old one", () => {
  mocks.params = { noteId: "note-1" };
  const { result, rerender } = openWithOldChat();
  mocks.params = { noteId: "note-2" };
  mocks.search = { chat: CHAT.id };
  rerender();
  expect(result.current.chatId).toBe(CHAT.id);
  expect(result.current.panel).toBe("open");
});
