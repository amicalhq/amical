import { defineConfig } from "vite-plus";

// https://vitejs.dev/config
export default defineConfig({
  resolve: {
    alias: {
      "@": new URL("./src", import.meta.url).pathname,
    },
  },
});
