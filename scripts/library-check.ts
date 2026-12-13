// Checks every hand-built library game locally, the way the platform will: assemble it,
// run its selftest (full solo + group games over real sockets), then the platform's
// acceptance check (3 players see each other, config served, title not hard-coded, wrong key refused).
// No cloud, no cost.
//
//   pnpm library:check [id ...]

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ACCEPTANCE_SCRIPT } from "../apps/home/src/lib/agents/contract";
// @ts-expect-error plain ESM helper shared with the home server
import { assemble, listLibrary } from "../apps/room/library/assemble.mjs";

const work = join(tmpdir(), "gamenight-library-check");
const deps = join(work, "_deps");
if (!existsSync(join(deps, "node_modules/socket.io"))) {
  mkdirSync(deps, { recursive: true });
  execFileSync("cp", [resolve(import.meta.dirname, "../apps/room/kit/package.json"), deps]);
  console.log("installing game deps once…");
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--silent"], { cwd: deps, stdio: "inherit" });
}
writeFileSync(join(deps, "acceptance.mjs"), ACCEPTANCE_SCRIPT);

const only = process.argv.slice(2);
const games = (listLibrary() as { id: string; title: string }[]).filter((m) => !only.length || only.includes(m.id));
const failed: string[] = [];
for (const meta of games) {
  const dir = join(work, meta.id);
  assemble(meta.id, dir);
  symlinkSync(join(deps, "node_modules"), join(dir, "node_modules"));
  try {
    execFileSync("npm", ["run", "--silent", "selftest"], { cwd: dir, stdio: "pipe", timeout: 120_000 });
    // acceptance.mjs resolves socket.io-client from its own folder (_deps).
    execFileSync(process.execPath, [join(deps, "acceptance.mjs"), dir], { stdio: "pipe", timeout: 60_000 });
    console.log(`✅ ${meta.id.padEnd(10)} ${meta.title}`);
  } catch (e) {
    const err = e as { stdout?: Buffer; stderr?: Buffer };
    console.log(`❌ ${meta.id.padEnd(10)} ${meta.title}\n${err.stdout?.toString().slice(-1500) ?? ""}${err.stderr?.toString().slice(-1500) ?? ""}`);
    failed.push(meta.id);
  }
}
console.log(failed.length ? `\n${failed.length} failed: ${failed.join(", ")}` : `\nall ${games.length} games pass`);
process.exit(failed.length ? 1 : 0);
