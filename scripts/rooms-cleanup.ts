// Lists Game Night sandboxes and terminates any that the home DB doesn't consider live.
//   pnpm rooms:cleanup [--dry-run]      (reads LUXOR_API_KEY from .env)
// Run on the home sandbox (needs the SQLite DB) or pass DATABASE_FILE.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LuxorSandbox } from "@luxorai/sandbox";

const envFile = resolve(import.meta.dirname, "../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
const dry = process.argv.includes("--dry-run");
const file = process.env.DATABASE_FILE ?? join(process.env.DATA_DIR ?? join(homedir(), "gamenight-data"), "gamenight.sqlite");
const db = new DatabaseSync(file, { readOnly: true });
const live = new Set(
  (db.prepare("SELECT provider_ref FROM games WHERE status IN ('building','live') AND provider_ref IS NOT NULL").all() as { provider_ref: string }[]).map((r) => r.provider_ref),
);

const sandbox = new LuxorSandbox();
for (const s of await sandbox.list({ tags: ["gamenight", "room"] })) {
  if (live.has(s.id)) {
    console.log(`keep      ${s.id}`);
    continue;
  }
  console.log(`${dry ? "would kill" : "terminate"} ${s.id}`);
  if (!dry) await s.close();
}
