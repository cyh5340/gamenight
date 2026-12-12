// Lists Game Night sandboxes and terminates any that the home DB doesn't consider live.
//   LUXOR_API_KEY=lx_... pnpm tsx scripts/rooms-cleanup.ts [--dry-run]
// Run on the home sandbox (needs the SQLite DB) or pass DATABASE_FILE.

import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LuxorSandbox } from "@luxorai/sandbox";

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
