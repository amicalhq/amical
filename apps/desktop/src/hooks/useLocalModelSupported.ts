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
 * Fails closed: `localSupported` is false until the query resolves true, so
 * callers never briefly treat local as available.
 */
export function useLocalModelSupported(): UseLocalModelSupportedResult {
  const query = api.models.isLocalModelSupported.useQuery(undefined, {
    staleTime: Infinity,
  });

  return {
    localSupported: query.data === true,
    isLoading: query.isLoading,
  };
}
