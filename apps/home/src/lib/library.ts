// The game library: saved, verified games that can be re-themed with a new config.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
}

export function saveTemplate(t: SaveTemplateInput): string {
  const id = `t_${newSecret(6)}`;
  const dir = join(config.dataDir, "templates");
  mkdirSync(dir, { recursive: true });
  const archivePath = join(dir, `${id}.tgz`);
  writeFileSync(archivePath, t.archive);
  db()
    .prepare(
      `INSERT INTO templates (id, source_game_id, title, style, mechanic, min_players, max_players, default_config, archive_path, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, t.sourceGameId, t.title, t.style, t.mechanic, t.minPlayers, t.maxPlayers, t.defaultConfig, archivePath, Date.now());
  return id;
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
