// The game library: saved, verified games that can be re-themed with a new config.
// Three sources: the hand-built games in the repo (apps/room/library, loaded at startup),
// games an agent built from scratch, and games an agent adapted from open source.
// Every enabled game is also baked into the VM image (see image.ts) so it starts instantly.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { config, newSecret } from "./config";
import { db, type TemplateRow } from "./db";

/** A template is retired after this many failed re-deploys. */
const MAX_FAILURES = 3;

export interface SaveTemplateInput {
  sourceGameId: string;
  title: string;
  style: string;
  mechanic: string;
  minPlayers: number;
  maxPlayers: number;
  defaultConfig: string;
  archive: Uint8Array;
  source?: "built" | "online";
  sourceUrl?: string | null;
  license?: string | null;
}

export function saveTemplate(t: SaveTemplateInput): string {
  const id = `t_${newSecret(6)}`;
  const dir = join(config.dataDir, "templates");
  mkdirSync(dir, { recursive: true });
  const archivePath = join(dir, `${id}.tgz`);
  writeFileSync(archivePath, t.archive);
  const hash = createHash("sha256").update(t.archive).digest("hex");
  db()
    .prepare(
      `INSERT INTO templates (id, source_game_id, title, style, mechanic, min_players, max_players, default_config, archive_path, created_at, source, source_url, license, archive_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, t.sourceGameId, t.title, t.style, t.mechanic, t.minPlayers, t.maxPlayers, t.defaultConfig, archivePath, Date.now(), t.source ?? "built", t.sourceUrl ?? null, t.license ?? null, hash);
  return id;
}

// ---- hand-built games from the repo --------------------------------------------------------

interface RepoMeta {
  id: string;
  engine: "arcade" | null;
  title: string;
  style: string;
  mechanic: string;
  minPlayers: number;
  maxPlayers: number;
}

/** apps/room/library in the deployed checkout (the home server runs from apps/home). */
export function repoLibraryDir(): string {
  return process.env.LIBRARY_SRC_DIR || resolve(process.cwd(), "../room/library");
}

/** The arcade engine, also given to build agents as a starting point. */
export function engineDir(): string {
  return join(repoLibraryDir(), "_engine");
}

function files(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const p = join(dir, name);
      if (name === "node_modules") return [];
      return statSync(p).isDirectory() ? files(p) : [p];
    });
}

/** Same as apps/room/library/assemble.mjs: engine games are _engine/ + the game's own files. */
export function assembleRepoGame(id: string, outDir: string): RepoMeta {
  const src = join(repoLibraryDir(), id);
  const meta = JSON.parse(readFileSync(join(src, "meta.json"), "utf8")) as RepoMeta;
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(join(repoLibraryDir(), "_shared"), outDir, { recursive: true }); // look.js, used by every game
  if (meta.engine === "arcade") cpSync(engineDir(), outDir, { recursive: true });
  cpSync(src, outDir, { recursive: true, filter: (p) => !p.includes("node_modules") && !/selftest-\d+\.json$/.test(p) });
  return meta;
}

/** Content hash of a folder (paths + bytes), stable across re-assembly unlike a tarball's. */
function hashDir(dir: string): string {
  const h = createHash("sha256");
  for (const f of files(dir)) h.update(relative(dir, f)).update("\0").update(readFileSync(f)).update("\0");
  return h.digest("hex");
}

/**
 * Loads the repo's hand-built games into the library (new or changed ones get a fresh archive),
 * retires repo games that were removed, and retires the old agent-built library seeds that the
 * hand-built games replace. Runs at startup; cheap (local files only).
 */
export function syncRepoLibrary(): { added: string[]; updated: string[]; retired: number } {
  const src = repoLibraryDir();
  const out = { added: [] as string[], updated: [] as string[], retired: 0 };
  if (!existsSync(src)) {
    console.warn(`[library] no repo library at ${src}`);
    return out;
  }
  const work = join(config.dataDir, "library");
  const archives = join(config.dataDir, "templates");
  mkdirSync(archives, { recursive: true });
  const ids: string[] = [];
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith("_") || !existsSync(join(src, entry.name, "meta.json"))) continue;
    const dir = join(work, entry.name);
    const meta = assembleRepoGame(entry.name, dir);
    const id = `lib_${meta.id}`;
    ids.push(id);
    const hash = hashDir(dir);
    const existing = db().prepare("SELECT archive_hash FROM templates WHERE id = ?").get(id) as { archive_hash: string | null } | undefined;
    if (existing?.archive_hash === hash) continue;
    const archivePath = join(archives, `${id}.tgz`);
    execFileSync("tar", ["-czf", archivePath, "-C", dir, "."]);
    const defaultConfig = readFileSync(join(dir, "game.config.json"), "utf8");
    db()
      .prepare(
        `INSERT INTO templates (id, source_game_id, title, style, mechanic, min_players, max_players, default_config, archive_path, created_at, source, archive_hash, enabled, failures)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'library', ?, 1, 0)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, style = excluded.style, mechanic = excluded.mechanic,
           min_players = excluded.min_players, max_players = excluded.max_players, default_config = excluded.default_config,
           archive_path = excluded.archive_path, archive_hash = excluded.archive_hash, enabled = 1, failures = 0`,
      )
      .run(id, meta.title, meta.style, meta.mechanic, meta.minPlayers, meta.maxPlayers, defaultConfig, archivePath, Date.now(), hash);
    (existing ? out.updated : out.added).push(id);
  }
  const placeholders = ids.map(() => "?").join(",") || "''";
  out.retired += Number(db().prepare(`UPDATE templates SET enabled = 0 WHERE source = 'library' AND enabled = 1 AND id NOT IN (${placeholders})`).run(...ids).changes);
  // The first library was seeded by an agent (mostly solo designs); the hand-built games replace it.
  out.retired += Number(
    db().prepare("UPDATE templates SET enabled = 0 WHERE source = 'built' AND enabled = 1 AND source_game_id IN (SELECT id FROM games WHERE group_id = 'library-seed')").run().changes,
  );
  return out;
}

/** Enabled templates, most used and newest first (the catalog the Linq agent picks from). */
export function listTemplates(limit = 40): TemplateRow[] {
  return db()
    .prepare("SELECT * FROM templates WHERE enabled = 1 ORDER BY uses DESC, created_at DESC LIMIT ?")
    .all(limit) as unknown as TemplateRow[];
}

export function getTemplate(id: string): TemplateRow | undefined {
  return db().prepare("SELECT * FROM templates WHERE id = ? AND enabled = 1").get(id) as TemplateRow | undefined;
}

export function readArchive(t: TemplateRow): Uint8Array {
  return readFileSync(t.archive_path);
}

export function markTemplateUsed(id: string): void {
  db().prepare("UPDATE templates SET uses = uses + 1 WHERE id = ?").run(id);
}

export function markTemplateFailed(id: string): void {
  db()
    .prepare("UPDATE templates SET failures = failures + 1, enabled = CASE WHEN failures + 1 >= ? THEN 0 ELSE enabled END WHERE id = ?")
    .run(MAX_FAILURES, id);
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * Make a proposed config safe to drop into a template: same shape as the template's own
 * config. Every key the template has is kept; values must have the same type (otherwise
 * the default is used); keys the template doesn't know are ignored; `_describe` is the
 * template's. So a bad or partial proposal can't break the game.
 */
export function mergeConfig(defaults: Json, proposed: Json): Json {
  if (Array.isArray(defaults)) {
    if (!Array.isArray(proposed) || proposed.length === 0) return defaults;
    const sample = defaults[0];
    return sample === undefined ? proposed : proposed.map((v) => mergeConfig(sample, v));
  }
  if (defaults !== null && typeof defaults === "object") {
    if (proposed === null || typeof proposed !== "object" || Array.isArray(proposed)) return defaults;
    const out: { [key: string]: Json } = {};
    for (const [key, value] of Object.entries(defaults)) {
      out[key] = key === "_describe" || !(key in proposed) ? value : mergeConfig(value, proposed[key]!);
    }
    return out;
  }
  if (typeof defaults === "number") return typeof proposed === "number" && Number.isFinite(proposed) ? proposed : defaults;
  if (typeof defaults === "string") return typeof proposed === "string" && proposed.trim() ? proposed.slice(0, 400) : defaults;
  if (typeof defaults === "boolean") return typeof proposed === "boolean" ? proposed : defaults;
  return proposed ?? defaults;
}
