import { defineConfig } from "vite";
import { resolve } from "path";
import { posthogSourceMapPlugins } from "./vite.posthog";

// https://vitejs.dev/config
export default defineConfig(async () => {
  // @ts-ignore
  const { default: tailwindcss } = await import("@tailwindcss/vite");

  return {
    plugins: [tailwindcss(), ...posthogSourceMapPlugins()],
    resolve: {
      alias: {
        "@": resolve(__dirname, "src"),
      },
    },
    optimizeDeps: {
      exclude: ["better-sqlite3"],
    },
    build: {
      rollupOptions: {
        input: {
          main: resolve(__dirname, "onboarding.html"),
          guide: resolve(__dirname, "permission-guide.html"),
        },
      },
    },
  };
});
