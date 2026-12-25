import { useEffect } from "react";
import { SyncIdSchema } from "@amical/api-contracts/apps/v1";
import { z } from "zod";
import { AskChat } from "../../components/ask/ask-chat";
import { useAsk, useAskStatus } from "../../components/ask/ask-context";

/** `note`: the note that the user came from with "Open full page". */
export const chatSearchSchema = z.object({
  note: SyncIdSchema.optional().catch(undefined),
  chat: z.string().optional().catch(undefined),
});

/** The current chat as a full page. */
export default function ChatPage() {
  const { enabled } = useAskStatus();
  const { title, field } = useAsk();
  useEffect(() => {
    if (enabled) field.current?.focus();
  }, [enabled, field]);

  if (!enabled) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center border-b px-6 text-sm font-semibold">
        <span className="truncate" title={title}>
          {title}
        </span>
      </div>
      <AskChat variant="page" />
    </div>
  );
}
