import { api } from "@/trpc/react";

/**
 * Refetches the dictation settings when they change elsewhere, such as the
 * tray or widget language menu. Each window has its own React Query cache.
 */
export const useDictationSettingsSync = () => {
  const utils = api.useUtils();

  api.settings.dictationSettingsUpdates.useSubscription(undefined, {
    onData: () => void utils.settings.getDictationSettings.invalidate(),
    onError: (error) => {
      console.error("Dictation settings sync subscription error:", error);
    },
  });
};
