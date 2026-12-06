import { api } from "@/trpc/react";

type UseLocalModelSupportedResult = {
  localSupported: boolean;
  isLoading: boolean;
};

/**
 * Whether local models (speech and language) can run on this machine.
 * Local models require macOS 15+ (the bundled bindings only load there).
 *
 * The value is constant for the process lifetime, so it's cached indefinitely.
 * Fails closed: `localSupported` is false until the query resolves true (and
 * whenever disabled), so callers never briefly treat local as available.
 */
export function useLocalModelSupported(options?: {
  enabled?: boolean;
}): UseLocalModelSupportedResult {
  const enabled = options?.enabled ?? true;
  const query = api.models.isLocalModelSupported.useQuery(undefined, {
    staleTime: Infinity,
    enabled,
  });

  return {
    localSupported: query.data === true,
    isLoading: enabled && query.isLoading,
  };
}
