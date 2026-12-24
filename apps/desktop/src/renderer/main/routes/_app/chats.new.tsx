import { createFileRoute } from "@tanstack/react-router";
import ChatPage, { chatSearchSchema } from "../../pages/chats/chat";

// A chat with no id yet. The page shows the current chat, so it shows the
// new chat also after its first question gave it an id.
export const Route = createFileRoute("/_app/chats/new")({
  component: ChatPage,
  validateSearch: chatSearchSchema,
});
