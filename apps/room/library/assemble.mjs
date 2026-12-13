// The hand-built game library. Each folder is one game:
//   meta.json          id, title, style, mechanic, player range; "engine": "arcade" or null
//   game.config.json   everything a player sees (re-themed per chat)
//   public/game.js     the mini-game (engine games) | a full game (engine null)
// Engine games are assembled as _engine/ + the game's files on top.
//
//   node apps/room/library/assemble.mjs <out-dir>    assemble every game into <out-dir>/<id>

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const LIBRARY_DIR = dirname(fileURLToPath(import.meta.url));

export function listLibrary() {
  return readdirSync(LIBRARY_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("_") && existsSync(join(LIBRARY_DIR, d.name, "meta.json")))
    .map((d) => JSON.parse(readFileSync(join(LIBRARY_DIR, d.name, "meta.json"), "utf8")));
}

/** Writes the runnable game (no node_modules) to outDir. */
export function assemble(id, outDir) {
  const src = join(LIBRARY_DIR, id);
  const meta = JSON.parse(readFileSync(join(src, "meta.json"), "utf8"));
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(join(LIBRARY_DIR, "_shared"), outDir, { recursive: true }); // look.js, used by every game
  if (meta.engine === "arcade") cpSync(join(LIBRARY_DIR, "_engine"), outDir, { recursive: true });
  cpSync(src, outDir, { recursive: true, filter: (p) => !p.includes("node_modules") && !/selftest-\d+\.json$/.test(p) });
  return meta;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) throw new Error("usage: node assemble.mjs <out-dir>");
  for (const meta of listLibrary()) {
    assemble(meta.id, join(out, meta.id));
    console.log(`${meta.id}\t${meta.title}`);
  }
}
