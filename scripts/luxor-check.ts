// Cheap check of the Luxor workspace: creates one tiny sandbox (1 vCPU, 512 MB, 5 min max),
// prints its network mode and what it can reach, then terminates it. Costs fractions of a cent.
//   pnpm luxor:check

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { LuxorSandbox, stdoutText } from "@luxorai/sandbox";

const envFile = resolve(import.meta.dirname, "../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const sandbox = new LuxorSandbox();
const me = await sandbox.whoAmI();
console.log(`workspace owner: ${me.ownerType}/${me.ownerId}`);
const session = await sandbox.createAndWait({ name: "gamenight-check", cpuCores: 1, memoryMb: 512, maxDurationMs: 5 * 60_000 });
try {
  const s = session as unknown as { networkMode?: string; networkRestrictionReason?: string };
  console.log(`network mode: ${s.networkMode ?? "unknown"}${s.networkRestrictionReason ? ` (${s.networkRestrictionReason})` : ""}`);
  const res = await session.exec("bash", {
    args: ["-lc", `for u in https://api.linqapp.com https://api.anthropic.com https://registry.npmjs.org https://example.com; do printf '%s %s\\n' "$(curl -s -o /dev/null -m 8 -w '%{http_code}' $u || echo ERR)" $u; done; node --version; claude --version`],
    timeoutMs: 60_000,
  });
  console.log("reachability (000/ERR = blocked):");
  console.log(stdoutText(res));
} finally {
  await session.close();
  console.log("sandbox terminated");
}
