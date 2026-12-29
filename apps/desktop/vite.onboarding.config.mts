import { defineConfig } from "vite-plus";
import { resolve } from "path";
import { posthogSourceMapPlugins } from "./vite.posthog";
import { reactCompiler } from "./vite.react-compiler";

// https://vitejs.dev/config
export default defineConfig(async () => {
  // @ts-ignore
  const { default: tailwindcss } = await import("@tailwindcss/vite");

  return {
    plugins: [reactCompiler(), tailwindcss(), ...posthogSourceMapPlugins()],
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
        },
      },
    },
  };
});
