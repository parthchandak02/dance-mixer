// One colour per song, in the order songs were added. Never orange: orange means "selected / main action".
// Values come from the theme (tokens.css --song-1..8) so they suit light and dark.
const VARS = Array.from({ length: 8 }, (_, i) => `--song-${i + 1}`);
const FALLBACK = ["#4fb6ac", "#5ea8e8", "#8f84e8", "#d97bb0", "#9fc65c", "#e0b84a", "#6cc3e0", "#c0a483"];
let cache: string[] | null = null;
function hues() {
  if (cache) return cache;
  const cs = getComputedStyle(document.documentElement);
  cache = VARS.map((v, i) => cs.getPropertyValue(v).trim() || FALLBACK[i]);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { cache = null; });
  return cache;
}
export const songColor = (index: number) => { const h = hues(); return h[((index % h.length) + h.length) % h.length]; };
// Stable colour for any id (library songs, Claude mixes) so a song looks the same everywhere.
export const colorForId = (id: string) => { let n = 0; for (const c of id) n = (n * 31 + c.charCodeAt(0)) >>> 0; return songColor(n); };
