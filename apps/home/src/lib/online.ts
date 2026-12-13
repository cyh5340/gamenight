// Last resort when nothing in the library fits: find open-source browser games on GitHub that
// a build agent can adapt (instead of writing one from nothing). Only permissive licenses, so
// the adapted game can be hosted and saved to the library; its license travels with it.
//
// GitHub REST API: GET /search/repositories (docs.github.com/en/rest/search/search). Without a
// token it allows 10 searches a minute; GITHUB_TOKEN (any token, no scopes needed) raises that.

/** Licenses that allow adapting, hosting and redistributing with attribution (SPDX ids). */
export const PERMISSIVE_LICENSES = new Set(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD", "Unlicense", "Zlib", "CC0-1.0", "MIT-0"]);

export interface Candidate {
  fullName: string;
  url: string;
  description: string;
  stars: number;
  license: string;
  defaultBranch: string;
}

interface SearchItem {
  full_name: string;
  html_url: string;
  description: string | null;
  stargazers_count: number;
  license: { spdx_id: string | null } | null;
  default_branch: string;
  archived?: boolean;
  size?: number;
}

/**
 * Searches GitHub for browser games matching `query` (a few keywords from the planner, e.g.
 * "snake multiplayer canvas"). Returns up to `limit` permissively licensed JavaScript/TypeScript
 * repos, most-starred first. Never throws: no results is a normal answer.
 */
export async function searchOpenSourceGames(query: string, limit = 5, fetchImpl: typeof fetch = fetch): Promise<Candidate[]> {
  const words = query.replace(/[^\w\s-]/g, " ").trim().split(/\s+/).filter(Boolean).slice(0, 6).join(" ");
  if (!words) return [];
  const found: Candidate[] = [];
  // JavaScript first, then TypeScript; small repos only (a game, not an engine or a framework).
  for (const language of ["JavaScript", "TypeScript"]) {
    const q = `${words} game in:name,description,topics language:${language} stars:>=5 size:<20000 archived:false`;
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=20`;
    try {
      const res = await fetchImpl(url, {
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "gamenight-bot",
          ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        console.warn(`[online] GitHub search ${res.status}`);
        continue;
      }
      const body = (await res.json()) as { items?: SearchItem[] };
      for (const item of body.items ?? []) {
        const license = item.license?.spdx_id ?? "";
        if (!PERMISSIVE_LICENSES.has(license) || item.archived) continue;
        if (found.some((c) => c.fullName === item.full_name)) continue;
        found.push({
          fullName: item.full_name,
          url: item.html_url,
          description: (item.description ?? "").slice(0, 200),
          stars: item.stargazers_count,
          license,
          defaultBranch: item.default_branch,
        });
      }
    } catch (e) {
      console.warn("[online] GitHub search failed", (e as Error).message);
    }
    if (found.length >= limit) break;
  }
  return found.sort((a, b) => b.stars - a.stars).slice(0, limit);
}
