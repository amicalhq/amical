import { useEffect, useState } from "react";
import { api } from "@/trpc/react";
import { useDocumentVisible } from "@/renderer/main/hooks/use-document-visible";

export function useDictationStats() {
  // undefined means authentication is not yet known.
  const [userId, setUserId] = useState<string | null>();
  const visible = useDocumentVisible();
  const utils = api.useUtils();
  const { mutate: requestRefresh } =
    api.transcriptions.requestStatsRefresh.useMutation();

  api.auth.onAuthStateChange.useSubscription(undefined, {
    onData: (state) => {
      if (state.eventType === "auth-error") {
        setUserId(undefined);
        return;
      }
      setUserId(state.isAuthenticated ? (state.userId ?? undefined) : null);
    },
    onError: () => setUserId(undefined),
  });

  const stats = api.transcriptions.getLifetimeStats.useQuery();

  api.transcriptions.onStatsChanged.useSubscription(
    { visible },
    {
      onData: async () => {
        // Invalidation alone can reuse a first read that predates this change.
        await utils.transcriptions.getLifetimeStats.cancel();
        await utils.transcriptions.getLifetimeStats.invalidate();
      },
    },
  );

  useEffect(() => {
    if (userId === undefined) return;
    void utils.transcriptions.getLifetimeStats.invalidate();
    if (userId) requestRefresh();
  }, [userId, requestRefresh, utils]);

  return stats.data?.totalWords;
}
