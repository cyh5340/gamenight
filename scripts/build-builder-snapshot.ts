// Builds the Luxor snapshot every generated game starts from:
// base image (Node 24 + Claude Code preinstalled) + the starter kit with node_modules installed.
// Prints ROOM_SNAPSHOT_ID for the home server's environment.
//
//   LUXOR_API_KEY=lx_... pnpm tsx scripts/build-builder-snapshot.ts
//
// Costs a few minutes of one small sandbox plus snapshot storage.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { LuxorSandbox, stdoutText, stderrText } from "@luxorai/sandbox";

const KIT_SRC = resolve(import.meta.dirname, "../apps/room/kit");
const KIT_DIR = "/home/tenki/kit";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (name === "node_modules") return [];
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

const sandbox = new LuxorSandbox();
const session = await sandbox.createAndWait({ name: "gamenight-builder-base", maxDurationMs: 60 * 60_000, tags: ["gamenight", "builder-base"] });
console.log(`session ${session.id}`);
try {
  for (const f of files(KIT_SRC)) {
    const dest = `${KIT_DIR}/${relative(KIT_SRC, f)}`;
    await session.mkdir(dest.slice(0, dest.lastIndexOf("/")));
    await session.writeFile(dest, readFileSync(f));
  }
  const res = await session.exec("bash", {
    args: ["-lc", `cd ${KIT_DIR} && npm install --no-audit --no-fund && node --version && claude --version && node -e "import('express').then(()=>console.log('deps ok'))"`],
    timeoutMs: 600_000,
  });
  console.log(stdoutText(res), stderrText(res));
  if (res.exitCode !== 0) throw new Error("kit install failed");
  const snap = await sandbox.createSnapshotAndWait(session.id, { name: "gamenight-builder-base" });
  console.log(`\nROOM_SNAPSHOT_ID=${snap.id}`);
} finally {
  await session.close();
}
