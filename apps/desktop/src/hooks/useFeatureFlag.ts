import { api } from "@/trpc/react";
import { isFeatureFlagEnabled } from "@/utils/feature-flags";

type UseFeatureFlagResult = {
  enabled: boolean;
  value: string | boolean | undefined;
  payload: unknown;
  isLoading: boolean;
  isFetching: boolean;
  error: Error | null;
  refetch: () => Promise<unknown>;
};

export function useFeatureFlag(key: string): UseFeatureFlagResult {
  const utils = api.useUtils();
  const query = api.featureFlags.getFlag.useQuery({ key });
  // The main process fetches flags after this window has read them: keep
  // this flag in step with its values.
  api.featureFlags.onChange.useSubscription(undefined, {
    onData: ({ flags, payloads }) => {
      // The query's first read of a key the main process has not cached is
      // still running, and it returns the value.
      if (
        !(key in flags) &&
        utils.featureFlags.getFlag.getData({ key }) === undefined
      ) {
        return;
      }
      utils.featureFlags.getFlag.setData(
        { key },
        { value: flags[key], payload: payloads[key] },
      );
    },
    onError: (error) => {
      console.error("Feature flag subscription error:", error);
    },
  });
  const value = query.data?.value;

  return {
    enabled: isFeatureFlagEnabled(value),
    value,
    payload: query.data?.payload,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error as Error | null,
    refetch: query.refetch,
  };
}
