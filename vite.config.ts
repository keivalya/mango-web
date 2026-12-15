import { defineConfig } from "vite";

// Served from the root of https://mango.keivalya.com/, so every asset path starts with /.
export default defineConfig({
  base: "/",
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
