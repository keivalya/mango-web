import { defineConfig } from "vite";

// Served from https://www.keivalya.com/mango-web/, so every asset path starts with /mango-web/.
export default defineConfig({
  base: "/mango-web/",
  build: {
    target: "es2022",
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: { manualChunks: { three: ["three"] } },
    },
  },
});
