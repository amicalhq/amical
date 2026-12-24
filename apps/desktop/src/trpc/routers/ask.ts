import { ASK_LIMITS, SyncIdSchema } from "@amical/api-contracts/apps/v1";
import { observable } from "@trpc/server/observable";
import { z } from "zod";
import type { AskChatEvent, AskStatus } from "@/types/ask";
import { createRouter, procedure } from "../trpc";

const chatInput = z.object({ chatId: z.string().uuid() });

export const askRouter = createRouter({
  // Now, then after each change.
  onStatus: procedure.subscription(({ ctx }) =>
    observable<AskStatus>((emit) => {
      const { askService } = ctx.services;
      const onChange = () =>
        void askService.status().then((status) => emit.next(status));
      askService.on("status-changed", onChange);
      onChange();
      return () => askService.off("status-changed", onChange);
    }),
  ),

  // Every chat, newest question first.
  chats: procedure.query(({ ctx }) => ctx.services.askService.listChats()),

  // A chat came, went, or got a new title or question.
  onChatsChanged: procedure.subscription(({ ctx }) =>
    observable<void>((emit) => {
      const { askService } = ctx.services;
      const onChange = () => emit.next();
      askService.on("chats-changed", onChange);
      return () => askService.off("chats-changed", onChange);
    }),
  ),

  // One chat: now, then after each change, also while an answer is written.
  onChat: procedure
    .input(chatInput)
    .subscription(({ ctx, input: { chatId } }) =>
      observable<AskChatEvent>((emit) => {
        const { askService } = ctx.services;
        const onEvent = (id: string, event: AskChatEvent) => {
          if (id === chatId) emit.next(event);
        };
        askService.on("chat", onEvent);
        const chat = askService.getChat(chatId);
        emit.next(chat ? { kind: "chat", chat } : { kind: "deleted" });
        return () => askService.off("chat", onEvent);
      }),
    ),

  // Without a chat, the question starts a new one. Gives the chat.
  send: procedure
    .input(
      z.object({
        chatId: z.string().uuid().nullable(),
        text: z.string().trim().min(1).max(ASK_LIMITS.maxQuestionLength),
        noteIds: z.array(SyncIdSchema).max(ASK_LIMITS.maxNotes),
      }),
    )
    .mutation(({ ctx, input }) => ctx.services.askService.send(input)),

  stop: procedure
    .input(chatInput)
    .mutation(({ ctx, input }) => ctx.services.askService.stop(input.chatId)),

  // A new answer in place of the last one; also "Try again" after an error.
  regenerate: procedure
    .input(chatInput)
    .mutation(({ ctx, input }) =>
      ctx.services.askService.regenerate(input.chatId),
    ),

  rename: procedure
    .input(chatInput.extend({ title: z.string().trim().min(1).max(120) }))
    .mutation(({ ctx, input }) =>
      ctx.services.askService.rename(input.chatId, input.title),
    ),

  delete: procedure
    .input(chatInput)
    .mutation(({ ctx, input }) => ctx.services.askService.delete(input.chatId)),
});
