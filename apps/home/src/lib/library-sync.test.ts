import { mkdtempSync, existsSync, cpSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const repoLibrary = resolve(import.meta.dirname, "../../../room/library");
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "gn-lib-"));
// A copy, so the test can change a game without touching the repo.
const libCopy = mkdtempSync(join(tmpdir(), "gn-libsrc-"));
cpSync(repoLibrary, libCopy, { recursive: true, filter: (p) => !p.includes("node_modules") });
process.env.LIBRARY_SRC_DIR = libCopy;

const { useMemoryDb, db } = await import("./db");
const { syncRepoLibrary, listTemplates } = await import("./library");
const { unbakedTemplates, bakedPath } = await import("./image");
const { buildPrompt } = await import("./agents/luxor-agent");

beforeEach(() => useMemoryDb());

describe("hand-built library sync", () => {
  it("loads every repo game with an archive, and is a no-op when nothing changed", () => {
    const first = syncRepoLibrary();
    expect(first.added.length).toBe(10);
    const t = listTemplates(100);
    expect(t.every((x) => x.source === "library" && x.id.startsWith("lib_") && existsSync(x.archive_path) && x.archive_hash)).toBe(true);
    expect(t.find((x) => x.id === "lib_drawguess")).toMatchObject({ min_players: 2, style: "party" });
    expect(JSON.parse(t.find((x) => x.id === "lib_catch")!.default_config).title).toBe("Snack Attack");
    expect(syncRepoLibrary()).toEqual({ added: [], updated: [], retired: 0 });
  });

  it("re-archives a game whose files changed (so it gets re-baked)", () => {
    syncRepoLibrary();
    db().prepare("UPDATE templates SET baked_hash = archive_hash").run();
    expect(unbakedTemplates()).toHaveLength(0);
    const file = join(libCopy, "pop/public/game.js");
    writeFileSync(file, readFileSync(file, "utf8") + "\n// tweak\n");
    expect(syncRepoLibrary().updated).toEqual(["lib_pop"]);
    expect(unbakedTemplates().map((t) => t.id)).toEqual(["lib_pop"]);
  });

  it("retires the old agent-built library seeds", () => {
    db().prepare("INSERT INTO groups (id, created_at) VALUES ('library-seed', 0)").run();
    db().prepare("INSERT INTO games (id, slug, group_id, kind, status, created_at) VALUES ('seed1', 's', 'library-seed', 'generated', 'finished', 0)").run();
    db().prepare("INSERT INTO templates (id, source_game_id, title, style, mechanic, default_config, archive_path, created_at) VALUES ('t_old', 'seed1', 'Old', 'arcade', 'x', '{}', '/nope', 0)").run();
    expect(syncRepoLibrary().retired).toBe(1);
    expect(listTemplates(100).some((t) => t.id === "t_old")).toBe(false);
  });

  it("names a baked game's folder by its content, so a stale copy never matches", () => {
    syncRepoLibrary();
    const t = listTemplates(100).find((x) => x.id === "lib_catch")!;
    expect(bakedPath(t)).toBe(`/home/tenki/library/lib_catch-${t.archive_hash!.slice(0, 12)}`);
  });
});

describe("build prompt", () => {
  const spec = { style: "arcade" as const, playerCount: 3, title: "Snek", tagline: "t", theme: null, buildPrompt: "A snake game.", estMinutes: 8, mechanic: "snake" };

  it("points arcade builds at the engine and offers open-source games with their licenses", () => {
    const p = buildPrompt(spec, [{ fullName: "a/snake", url: "https://github.com/a/snake", description: "Snake", stars: 50, license: "MIT", defaultBranch: "main" }]);
    expect(p).toContain("cp -r /home/tenki/engine/. /home/tenki/game/");
    expect(p).toContain("https://github.com/a/snake (MIT, 50 stars)");
    expect(p).toContain("SOURCE.json");
  });

  it("leaves out the open-source section when there's nothing to adapt", () => {
    expect(buildPrompt({ ...spec, style: "party" }, [])).not.toContain("SOURCE.json");
  });
});
