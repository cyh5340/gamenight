import { describe, expect, it } from "vitest";
import { searchOpenSourceGames } from "./online";

const item = (name: string, license: string | null, stars: number, archived = false) => ({
  full_name: name,
  html_url: `https://github.com/${name}`,
  description: `${name} game`,
  stargazers_count: stars,
  license: license ? { spdx_id: license } : null,
  default_branch: "main",
  archived,
});

function fakeFetch(pages: Record<string, unknown[]>, seen: string[] = []): typeof fetch {
  return (async (url: string | URL) => {
    const q = new URL(String(url)).searchParams.get("q") ?? "";
    seen.push(q);
    const lang = /language:(\w+)/.exec(q)?.[1] ?? "";
    return new Response(JSON.stringify({ items: pages[lang] ?? [] }), { status: 200 });
  }) as typeof fetch;
}

describe("open-source game search", () => {
  it("keeps only permissive, unarchived repos, most-starred first", async () => {
    const seen: string[] = [];
    const found = await searchOpenSourceGames(
      "snake!! classic",
      5,
      fakeFetch(
        {
          JavaScript: [item("a/gpl-snake", "GPL-3.0", 900), item("b/snake", "MIT", 40), item("c/nolicense", null, 500), item("d/old", "MIT", 999, true)],
          TypeScript: [item("e/snake-ts", "Apache-2.0", 120), item("b/snake", "MIT", 40)],
        },
        seen,
      ),
    );
    expect(found.map((c) => [c.fullName, c.license])).toEqual([
      ["e/snake-ts", "Apache-2.0"],
      ["b/snake", "MIT"],
    ]);
    expect(seen[0]).toContain("snake classic game in:name,description,topics language:JavaScript");
  });

  it("returns nothing (never throws) when GitHub errors or the query is empty", async () => {
    const failing = (async () => new Response("rate limited", { status: 403 })) as unknown as typeof fetch;
    expect(await searchOpenSourceGames("tetris", 5, failing)).toEqual([]);
    expect(await searchOpenSourceGames("  !!  ", 5, failing)).toEqual([]);
  });
});
