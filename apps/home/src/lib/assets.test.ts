import { describe, expect, it } from "vitest";
import { fetchGameAssets } from "./assets";

const SVG = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>");

/** Fake Iconify + Google Fonts. `icons` maps "prefix|query" to an icon id. */
function fake(icons: Record<string, string>, licenses: Record<string, string>, seen: string[] = []): typeof fetch {
  return (async (input: string | URL) => {
    const url = new URL(String(input));
    seen.push(url.toString());
    if (url.hostname === "api.iconify.design" && url.pathname === "/search") {
      const prefix = url.searchParams.get("prefix")!;
      const id = icons[`${prefix}|${url.searchParams.get("query")}`];
      return Response.json({
        icons: id ? [id] : [],
        collections: id ? { [prefix]: { name: prefix, author: { name: "Someone" }, license: { spdx: licenses[prefix], title: licenses[prefix] } } } : {},
      });
    }
    if (url.hostname === "api.iconify.design") return new Response(SVG, { headers: { "content-type": "image/svg+xml" } });
    if (url.hostname === "fonts.googleapis.com")
      return new Response(
        "@font-face { font-family: 'X'; font-weight: 400; src: url(https://fonts.gstatic.com/a.woff2) format('woff2'); unicode-range: U+0100-024F; }\n" +
          "@font-face { font-family: 'X'; font-weight: 700; src: url(https://fonts.gstatic.com/b.woff2) format('woff2'); unicode-range: U+0000-00FF, U+0131; }",
      );
    if (url.hostname === "fonts.gstatic.com") return new Response(new Uint8Array(1000));
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
}

describe("on-demand game assets", () => {
  it("fetches one image per character (falling back through keywords) and the font", async () => {
    const seen: string[] = [];
    const a = await fetchGameAssets(
      { artStyle: "twemoji", font: "Fredoka", queries: [{ emoji: "🐦", keywords: ["pigeon", "bird"] }, { emoji: "🍞", keywords: ["bread"] }, { emoji: "👻", keywords: ["nothing-here"] }] },
      fake({ "twemoji|bird": "twemoji:bird", "twemoji|bread": "twemoji:bread" }, { twemoji: "CC-BY-4.0" }, seen),
    );
    expect(a.art.images).toEqual({ "🐦": "assets/art-0.svg", "🍞": "assets/art-1.svg" });
    expect(a.art.fontFamily).toBe("Fredoka");
    // Only the basic-latin font file is downloaded.
    expect(seen.filter((u) => u.includes("gstatic"))).toEqual(["https://fonts.gstatic.com/b.woff2"]);
    expect(a.files.map((f) => f.path).sort()).toEqual(["assets/art-0.svg", "assets/art-1.svg", "assets/font-0.woff2", "assets/font.css"]);
    expect(a.art.credits).toEqual(["Art: twemoji by Someone (CC-BY-4.0)", "Font: Fredoka (SIL Open Font License)"]);
  });

  it("refuses unknown styles/fonts and icon sets without an allowed license", async () => {
    const seen: string[] = [];
    const a = await fetchGameAssets(
      { artStyle: "openmoji", font: "Comic Sans", queries: [{ emoji: "🐦", keywords: ["bird"] }] },
      fake({ "openmoji|bird": "openmoji:bird" }, { openmoji: "CC-BY-SA-4.0" }, seen),
    );
    expect(a).toEqual({ files: [], art: {} });
    expect(seen).toEqual([]);
    const b = await fetchGameAssets({ artStyle: "noto", queries: [{ emoji: "🐦", keywords: ["bird"] }] }, fake({ "noto|bird": "noto:bird" }, { noto: "CC-BY-SA-4.0" }));
    expect(b.art.images).toBeUndefined();
  });

  it("tints single-color icon sets with the theme color", async () => {
    const seen: string[] = [];
    await fetchGameAssets({ artStyle: "game-icons", tint: "#ffb347", queries: [{ emoji: "🐦", keywords: ["bird"] }] }, fake({ "game-icons|bird": "game-icons:bird" }, { "game-icons": "CC-BY-3.0" }, seen));
    expect(seen.at(-1)).toBe("https://api.iconify.design/game-icons/bird.svg?color=%23ffb347");
  });

  it("gives up after the time budget instead of holding up the game", async () => {
    const hang = (() => new Promise(() => {})) as unknown as typeof fetch;
    const t0 = Date.now();
    expect(await fetchGameAssets({ artStyle: "noto", queries: [{ emoji: "🐦", keywords: ["bird"] }] }, hang, 200)).toEqual({ files: [], art: {} });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});
