// Art and a font for one re-themed game, fetched when the game is set up and written into that
// game's folder in the chat VM. Nothing is pre-stored or cached: each game downloads only the
// handful of files it uses. Any failure just leaves that character as its emoji.
//
// Images: Iconify's public API (iconify.design/docs/api): GET /search?query=&prefix=&limit=
// returns "prefix:name" ids plus each icon set's license; GET /{prefix}/{name}.svg returns the SVG.
// Fonts: Google Fonts CSS2 API (developers.google.com/fonts/docs/css2), self-served woff2.

/** Image styles we allow, all permissively licensed (checked again against the API's license data). */
export const ART_STYLES = ["fluent-emoji-flat", "noto", "twemoji", "emojione", "fxemoji", "game-icons", "pixelarticons"] as const;
/** Single-color sets: tinted with the palette so they match the theme. */
const MONOCHROME = new Set(["game-icons", "pixelarticons"]);
const OK_LICENSES = new Set(["MIT", "Apache-2.0", "CC-BY-4.0", "CC-BY-3.0", "OFL-1.1", "CC0-1.0", "ISC"]);
/** Licenses that require a credit line. */
const NEEDS_CREDIT = new Set(["CC-BY-4.0", "CC-BY-3.0"]);

/** Display fonts we allow: each checked to be OFL or Apache in github.com/google/fonts. */
export const FONTS: Record<string, string> = {
  Fredoka: "OFL",
  "Baloo 2": "OFL",
  Bungee: "OFL",
  "Press Start 2P": "OFL",
  Creepster: "OFL",
  Rye: "OFL",
  "Luckiest Guy": "Apache-2.0",
  Bangers: "OFL",
  Pacifico: "OFL",
  "Permanent Marker": "Apache-2.0",
  Orbitron: "OFL",
  Lobster: "OFL",
  "Mountains of Christmas": "Apache-2.0",
  "Black Ops One": "OFL",
  Nunito: "OFL",
  Righteous: "OFL",
};

const ICONIFY = "https://api.iconify.design";
const MAX_IMAGES = 12;
const MAX_BYTES = 1_500_000;
/** Google serves woff2 to modern browsers, chosen by User-Agent. */
const BROWSER_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

export interface ArtQuery {
  emoji: string;
  keywords: string[];
}

export interface GameAssets {
  /** Files to write under the game's public/ folder. */
  files: { path: string; data: Uint8Array }[];
  /** Goes into game.config.json "art" (read by look.js). */
  art: { images?: Record<string, string>; fontCss?: string; fontFamily?: string; credits?: string[] };
}

type Fetch = typeof fetch;

async function getJson<T>(f: Fetch, url: string, ms: number): Promise<T | null> {
  try {
    const res = await f(url, { headers: { "user-agent": "gamenight-bot" }, signal: AbortSignal.timeout(ms) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

async function getBytes(f: Fetch, url: string, ms: number, headers: Record<string, string> = {}): Promise<Uint8Array | null> {
  try {
    const res = await f(url, { headers: { "user-agent": "gamenight-bot", ...headers }, signal: AbortSignal.timeout(ms) });
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

interface SearchResult {
  icons?: string[];
  collections?: Record<string, { name?: string; author?: { name?: string }; license?: { spdx?: string; title?: string } }>;
}

/** One image per character: the first keyword that finds an icon in the chosen style wins. */
async function fetchImage(f: Fetch, style: string, q: ArtQuery, tint: string | null) {
  for (const kw of q.keywords.slice(0, 3)) {
    const query = kw.toLowerCase().replace(/[^a-z0-9 -]/g, " ").trim().slice(0, 40);
    if (!query) continue;
    const found = await getJson<SearchResult>(f, `${ICONIFY}/search?query=${encodeURIComponent(query)}&prefix=${style}&limit=32`, 5000);
    const id = found?.icons?.[0];
    const set = found?.collections?.[style];
    const license = set?.license?.spdx ?? "";
    if (!id || !OK_LICENSES.has(license)) continue;
    const name = id.split(":")[1];
    if (!name || !/^[a-z0-9-]+$/.test(name)) continue;
    const svg = await getBytes(f, `${ICONIFY}/${style}/${name}.svg${tint ? `?color=${encodeURIComponent(tint)}` : ""}`, 5000);
    if (!svg || svg.length > 200_000) continue;
    const credit = NEEDS_CREDIT.has(license) ? `Art: ${set?.name ?? style} by ${set?.author?.name ?? "its authors"} (${set?.license?.title ?? license})` : null;
    return { svg, credit };
  }
  return null;
}

/** The font's latin files, served by the game itself (no external requests from players' phones). */
async function fetchFont(f: Fetch, family: string) {
  const css = await getBytes(f, `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@400;700&display=swap`, 5000, { "user-agent": BROWSER_UA });
  if (!css) return null;
  const text = new TextDecoder().decode(css);
  // One @font-face per weight and script; keep the basic latin ones (U+0000-00FF).
  const blocks = text.split("@font-face").slice(1).filter((b) => /unicode-range:[^;]*U\+0000-00FF/i.test(b) || !/unicode-range/i.test(b));
  const files: { path: string; data: Uint8Array }[] = [];
  const faces: string[] = [];
  for (const [i, block] of blocks.slice(0, 2).entries()) {
    const url = /url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/.exec(block)?.[1];
    const weight = /font-weight:\s*(\d+)/.exec(block)?.[1] ?? "400";
    if (!url) continue;
    const data = await getBytes(f, url, 8000);
    if (!data || data.length > 400_000) continue;
    files.push({ path: `assets/font-${i}.woff2`, data });
    faces.push(`@font-face{font-family:"${family}";font-weight:${weight};font-display:swap;src:url(font-${i}.woff2) format("woff2");}`);
  }
  if (!faces.length) return null;
  files.push({ path: "assets/font.css", data: new TextEncoder().encode(faces.join("\n")) });
  return { files, license: FONTS[family] };
}

/**
 * Fetches what one re-themed game needs: an image for each character in the chosen art style,
 * and the chosen display font. Runs in parallel with a total time budget; whatever doesn't
 * arrive in time (or isn't found) stays an emoji / the system font.
 */
export async function fetchGameAssets(
  input: { artStyle?: string; font?: string; queries: ArtQuery[]; tint?: string },
  f: Fetch = fetch,
  budgetMs = 10_000,
): Promise<GameAssets> {
  const out: GameAssets = { files: [], art: {} };
  const credits = new Set<string>();
  const style = (ART_STYLES as readonly string[]).includes(input.artStyle ?? "") ? input.artStyle! : null;
  const family = input.font && FONTS[input.font] ? input.font : null;
  const queries = [...new Map(input.queries.filter((q) => q.emoji && q.keywords?.length).map((q) => [q.emoji, q])).values()].slice(0, MAX_IMAGES);

  const work = Promise.all([
    style
      ? Promise.all(queries.map((q) => fetchImage(f, style, q, MONOCHROME.has(style) ? (input.tint ?? null) : null).then((r) => ({ q, r }))))
      : Promise.resolve([]),
    family ? fetchFont(f, family) : Promise.resolve(null),
  ]);
  const done = await Promise.race([work, new Promise<null>((r) => setTimeout(() => r(null), budgetMs))]);
  if (!done) return out;
  const [images, font] = done;

  let bytes = 0;
  const map: Record<string, string> = {};
  images.forEach(({ q, r }, i) => {
    if (!r || bytes + r.svg.length > MAX_BYTES) return;
    bytes += r.svg.length;
    const path = `assets/art-${i}.svg`;
    out.files.push({ path, data: r.svg });
    map[q.emoji] = path;
    if (r.credit) credits.add(r.credit);
  });
  if (Object.keys(map).length) out.art.images = map;
  if (font && bytes + font.files.reduce((n, x) => n + x.data.length, 0) <= MAX_BYTES * 1.5) {
    out.files.push(...font.files);
    out.art.fontCss = "assets/font.css";
    out.art.fontFamily = family!;
    credits.add(`Font: ${family} (${font.license === "OFL" ? "SIL Open Font License" : font.license})`);
  }
  if (credits.size) out.art.credits = [...credits];
  return out;
}
