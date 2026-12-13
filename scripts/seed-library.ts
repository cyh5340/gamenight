// Seed the game library with a starter set of mechanics (fresh Codex builds, saved as templates).
//   pnpm seed:library              start seeding (runs on the home server, 2 at a time)
//   pnpm seed:library --status     show templates and seeding progress
// Costs: one fresh build per idea (~50k tokens + a few sandbox-minutes each).

import { existsSync } from "node:fs";
import { resolve } from "node:path";

const envFile = resolve(import.meta.dirname, "../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
const url = `${process.env.PUBLIC_URL}/api/admin/library`;
const headers = { authorization: `Bearer ${process.env.ADMIN_TOKEN}`, "content-type": "application/json" };

// One per core mechanic, all visual; the Linq agent re-themes these for each person.
const IDEAS = [
  "catch falling things in a basket before they hit the ground",
  "dodge obstacles raining down while collecting bonuses",
  "tap targets that pop up before they vanish, whack-a-mole style",
  "stack swinging blocks as high as you can with perfect timing",
  "fling or flick objects at a moving target for points",
  "draw a secret word while everyone else races to tap the right answer",
  "flip-card memory match race",
  "reaction duel: tap the instant the signal appears, but not before",
];

if (process.argv.includes("--status")) {
  const res = await fetch(url, { headers });
  console.log(JSON.stringify(await res.json(), null, 2));
} else {
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify({ ideas: IDEAS }) });
  console.log(res.status, await res.text());
}
