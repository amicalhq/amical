import { QueryClient } from "@tanstack/react-query";

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Requests go to the main process, so they must not wait for a network.
        networkMode: "always",
        // Some answers come from the cloud. "always" turns this off by default.
        refetchOnReconnect: true,
        retry: false,
        refetchOnWindowFocus: false,
      },
      mutations: { networkMode: "always" },
    },
  });
}
