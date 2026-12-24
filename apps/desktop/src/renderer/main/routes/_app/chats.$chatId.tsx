import { useLayoutEffect } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useAsk } from "../../components/ask/ask-context";
import ChatPage, { chatSearchSchema } from "../../pages/chats/chat";

export const Route = createFileRoute("/_app/chats/$chatId")({
  component: ChatRoute,
  validateSearch: chatSearchSchema,
});

function ChatRoute() {
  const { chatId } = Route.useParams();
  const { setChatId } = useAsk();
  // The chat of the address becomes the current chat, before the first paint.
  useLayoutEffect(() => setChatId(chatId), [chatId, setChatId]);
  return <ChatPage />;
}
