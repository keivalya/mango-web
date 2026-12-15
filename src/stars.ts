// The GitHub link's star count. The build writes it into the header (vite.config.ts), so it shows
// without JavaScript and nothing shifts as the page loads. Once the page has loaded, the browser
// asks GitHub for the current count (src/main.ts), so a star given since the last build shows.

export const STARS_API = "https://api.github.com/repos/keivalya/mango";

const short = (n: number) =>
  n < 1000 ? String(n) : n < 10000 ? `${Math.floor(n / 100) / 10}k+` : `${Math.floor(n / 1000)}k+`;

/** The link's text and accessible name; without a count the link simply reads "GitHub". */
export function starsMarkup(count: number | null): { html: string; label: string } {
  const s = count === 1 ? "" : "s";
  return count === null
    ? { html: `<span class="stars-only">GitHub</span>`, label: "Mango on GitHub" }
    : { html: `<b>${short(count)}</b> <span class="stars-word">GitHub</span> star${s}`, label: `Mango on GitHub, ${count} star${s}` };
}
