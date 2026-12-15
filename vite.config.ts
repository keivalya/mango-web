import { defineConfig, type Plugin } from "vite";
import { STARS_API, starsMarkup } from "./src/stars";

/** Mango's GitHub star count, written into the header at build time, so it shows without
 *  JavaScript and nothing shifts as the page loads; the page brings it up to date once loaded.
 *  Without the network the link simply reads "GitHub". */
function githubStars(): Plugin {
  let count: number | null = null;
  return {
    name: "github-stars",
    async buildStart() {
      try {
        const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
        const token = env?.GITHUB_TOKEN;
        const res = await fetch(STARS_API, {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "mango-web-build",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const stars = (await res.json()).stargazers_count;
        count = typeof stars === "number" ? stars : null;
      } catch (error) {
        this.warn(`GitHub star count unavailable (${error}); the link reads "GitHub".`);
      }
    },
    transformIndexHtml(html) {
      const { html: text, label } = starsMarkup(count);
      return html.replace("<!--stars-->", text).replace("%STARS_LABEL%", label);
    },
  };
}

// Served from the root of https://mango.keivalya.com/, so every asset path starts with /.
export default defineConfig({
  base: "/",
  plugins: [githubStars()],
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
