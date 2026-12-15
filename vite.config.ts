import { defineConfig, type Plugin } from "vite";

const REPO = "keivalya/mango";

/** Mango's GitHub star count, written into the header at build time, so the page makes no request
 *  for it and nothing shifts as it loads. The site rebuilds daily to keep the count current.
 *  Without the network the link simply reads "GitHub". */
function githubStars(): Plugin {
  let count: number | null = null;
  const short = (n: number) =>
    n < 1000 ? String(n) : n < 10000 ? `${Math.floor(n / 100) / 10}k+` : `${Math.floor(n / 1000)}k+`;
  return {
    name: "github-stars",
    async buildStart() {
      try {
        const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
        const token = env?.GITHUB_TOKEN;
        const res = await fetch(`https://api.github.com/repos/${REPO}`, {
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
      const s = count === 1 ? "" : "s";
      const text = count === null
        ? `<span class="stars-only">GitHub</span>`
        : `<b>${short(count)}</b> <span class="stars-word">GitHub</span> star${s}`;
      const label = count === null ? "Mango on GitHub" : `Mango on GitHub, ${count} star${s}`;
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
