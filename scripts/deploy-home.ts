// Deploy (or redeploy) the home server to one sticky Luxor sandbox. Idempotent.
//
//   pnpm deploy:home                 # full deploy: sandbox, code, URL, Linq webhook, service
//   pnpm deploy:home --no-webhook    # skip creating/updating the Linq webhook subscription
//   pnpm deploy:home --fake-chat     # deploy in fake-chat mode (no real Linq traffic)
//
// What it does:
//  1. Finds the sticky sandbox tagged gamenight/home, or creates one (sticky = no timeout).
//  2. Uploads the committed code (git archive HEAD; .env is never included), installs, builds.
//  3. Gets a public URL for port 3000 and uses it as PUBLIC_URL (no Vercel/GitHub needed).
//  4. Points Linq's webhook at PUBLIC_URL/api/webhooks/linq and captures the signing secret.
//  5. Writes the server env to ~/gamenight.env (0600) and runs the app under systemd,
//     so it restarts on crash and after a sandbox reboot.
//  6. Saves PUBLIC_URL, LINQ_WEBHOOK_SECRET, LINQ_WEBHOOK_SUBSCRIPTION_ID and
//     LUXOR_HOME_SESSION_ID back into your local .env.
//
// Costs: the home sandbox runs until you terminate it (~$2/day at 1 vCPU / 2 GB at list price).

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import LinqAPIV3 from "@linqapp/sdk";
import { LuxorSandbox, stderrText, stdoutText, type Session } from "@luxorai/sandbox";

const ROOT = resolve(import.meta.dirname, "..");
const ENV_FILE = resolve(ROOT, ".env");
const HOME = "/home/tenki";
const PORT = 3000;
const TAGS = ["gamenight", "home"];
const WEBHOOK_EVENTS = ["message.received", "reaction.added", "reaction.removed"] as const;

const args = new Set(process.argv.slice(2));
const fakeChat = args.has("--fake-chat");
const skipWebhook = args.has("--no-webhook") || fakeChat;

// ---- local .env -------------------------------------------------------------------------

if (!existsSync(ENV_FILE)) throw new Error(`No .env at ${ENV_FILE}. Copy .env.example first.`);
process.loadEnvFile(ENV_FILE);
const env = process.env;

function saveLocalEnv(values: Record<string, string>): void {
  let text = readFileSync(ENV_FILE, "utf8");
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}=${value}`;
    const re = new RegExp(`^${key}=.*$`, "m");
    text = re.test(text) ? text.replace(re, line) : `${text.replace(/\n?$/, "\n")}${line}\n`;
    env[key] = value;
  }
  writeFileSync(ENV_FILE, text, { mode: 0o600 });
}

function need(name: string): string {
  const v = env[name];
  if (!v) throw new Error(`${name} is empty in .env`);
  return v;
}

need("LUXOR_API_KEY");
need("HASH_SECRET");
if (!fakeChat) need("LINQ_API_KEY");

const step = (msg: string) => console.log(`\n▸ ${msg}`);
const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

async function run(session: Session, script: string, opts: { root?: boolean; timeoutMs?: number } = {}) {
  const res = await session.exec("bash", {
    args: ["-lc", script],
    timeoutMs: opts.timeoutMs ?? 300_000,
    ...(opts.root ? { user: "root" } : {}),
    maxOutputBytes: 200_000,
  });
  const out = `${stdoutText(res)}\n${stderrText(res)}`.trim();
  if (res.exitCode !== 0) throw new Error(`Command failed (exit ${res.exitCode}): ${script.slice(0, 120)}\n${out.slice(-2000)}`);
  return stdoutText(res).trim();
}

// ---- 1. sandbox ---------------------------------------------------------------------------

const luxor = new LuxorSandbox();

async function findOrCreateSession(): Promise<Session> {
  if (env.LUXOR_HOME_SESSION_ID) {
    try {
      const s = await luxor.get(env.LUXOR_HOME_SESSION_ID);
      await s.refresh();
      return s;
    } catch {
      console.log(`  saved session ${env.LUXOR_HOME_SESSION_ID} is gone; looking for another`);
    }
  }
  const existing = (await luxor.list({ tags: TAGS })).at(0);
  if (existing) return existing;
  console.log("  creating a new sticky sandbox");
  return luxor.createAndWait({
    name: "gamenight-home",
    sticky: true,
    cpuCores: 1,
    memoryMb: 2048,
    diskSizeGb: 10,
    tags: TAGS,
  });
}

step("Home sandbox");
const session = await findOrCreateSession();
saveLocalEnv({ LUXOR_HOME_SESSION_ID: session.id });
console.log(`  session ${session.id}`);
const networkMode = (session as unknown as { networkMode?: string }).networkMode;
console.log(`  network mode: ${networkMode ?? "unknown"}`);

// ---- 2. code ---------------------------------------------------------------------------------

step("Uploading committed code");
const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).trim();
if (dirty) console.log("  ⚠ you have uncommitted changes; only committed code (HEAD) is deployed");
const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
const tarball = execFileSync("git", ["archive", "--format=tar.gz", "HEAD"], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
console.log(`  ${sha} (${(tarball.length / 1024).toFixed(0)} KB)`);
await session.writeFile(`${HOME}/deploy-${sha}.tgz`, tarball);

step("Installing and building (a few minutes the first time)");
const release = `${HOME}/releases/${sha}`;
const buildScript = [
  `rm -rf ${release} && mkdir -p ${release} ${HOME}/gamenight-data`,
  `tar -xzf ${HOME}/deploy-${sha}.tgz -C ${release} && rm ${HOME}/deploy-${sha}.tgz`,
  `cd ${release}`,
  `pnpm install --frozen-lockfile`,
  `pnpm --filter @gamenight/home build`,
  `ln -sfn ${release} ${HOME}/app`,
].join(" && ");
// Runs detached and is polled with short calls: one multi-minute exec stream can be reset
// mid-way (seen as ECONNRESET), which used to abort the deploy even though the build was fine.
const buildLog = `${HOME}/deploy-build.log`;
const buildExit = `${HOME}/deploy-build.exit`;
await run(session, `rm -f ${buildExit}; (setsid nohup bash -lc ${sh(`(${buildScript}) > ${buildLog} 2>&1; echo $? > ${buildExit}`)} > /dev/null 2>&1 &)`);
for (const started = Date.now(); ; ) {
  if (Date.now() - started > 900_000) throw new Error(`build timed out; see ${buildLog} in the home sandbox`);
  await new Promise((r) => setTimeout(r, 5000));
  const code = await run(session, `cat ${buildExit} 2>/dev/null || true`).catch(() => ""); // a dropped poll is fine
  if (code === "") continue;
  if (code !== "0") throw new Error(`build failed (exit ${code}):\n${await run(session, `tail -40 ${buildLog}`)}`);
  break;
}
// systemd doesn't load nvm, so bake node's absolute path into the unit (pnpm isn't needed at runtime).
const nodeBin = await run(session, "dirname \"$(command -v node)\"");

// ---- 3. public URL --------------------------------------------------------------------------

step("Public URL");
async function publicUrl(): Promise<string> {
  // A preview URL object outlives redeploys of this session; reuse it if we made one before.
  const bound = (await luxor.previewUrls.list({ sessionId: session.id })).find((p) => p.port === PORT);
  if (bound) return bound.previewUrl;
  try {
    const created = await luxor.previewUrls.create("gamenight-home", { sessionId: session.id, port: PORT });
    return created.previewUrl;
  } catch (e) {
    console.log(`  named preview URL unavailable (${(e as Error).message}); using a generated one`);
    return (await session.exposePort(PORT)).previewUrl;
  }
}
const PUBLIC_URL = (await publicUrl()).replace(/\/$/, "");
saveLocalEnv({ PUBLIC_URL });
console.log(`  ${PUBLIC_URL}`);

// ---- 4. Linq webhook --------------------------------------------------------------------------

if (!skipWebhook) {
  step("Linq webhook");
  const linq = new LinqAPIV3({ apiKey: need("LINQ_API_KEY"), baseURL: env.LINQ_BASE_URL || undefined });
  const target = `${PUBLIC_URL}/api/webhooks/linq?version=2026-02-03`;
  const { subscriptions } = await linq.webhookSubscriptions.list();
  const mine = subscriptions.find((s) => s.id === env.LINQ_WEBHOOK_SUBSCRIPTION_ID);
  const haveSecret = env.LINQ_WEBHOOK_SECRET?.startsWith("whsec_");

  if (mine && haveSecret) {
    // Keeps the signing secret; just follow the URL if it moved.
    if (mine.target_url !== target || !mine.is_active) {
      await linq.webhookSubscriptions.update(mine.id, { target_url: target, is_active: true, subscribed_events: [...WEBHOOK_EVENTS] });
      console.log("  updated existing subscription to the new URL");
    } else {
      console.log("  subscription already points here");
    }
  } else {
    // The signing secret is only returned at creation, so start fresh if we don't have it.
    if (mine) await linq.webhookSubscriptions.delete(mine.id);
    const stale = subscriptions.find((s) => s.target_url === target && s.id !== mine?.id);
    if (stale) await linq.webhookSubscriptions.delete(stale.id); // a target_url can be used once per account
    const created = await linq.webhookSubscriptions.create({ target_url: target, subscribed_events: [...WEBHOOK_EVENTS] });
    saveLocalEnv({ LINQ_WEBHOOK_SECRET: created.signing_secret, LINQ_WEBHOOK_SUBSCRIPTION_ID: created.id });
    console.log(`  created subscription ${created.id} (signing secret saved to .env)`);
  }
}

// ---- 5. server env + service ----------------------------------------------------------------------

step("Configuring and starting the service");
const serverEnv: Record<string, string | undefined> = {
  NODE_ENV: "production",
  PORT: String(PORT),
  PUBLIC_URL,
  // Rooms reach home through the same public URL.
  INTERNAL_URL: PUBLIC_URL,
  DATA_DIR: `${HOME}/gamenight-data`,
  FAKE_CHAT: fakeChat ? "1" : "0",
  LINQ_API_KEY: env.LINQ_API_KEY,
  LINQ_WEBHOOK_SECRET: env.LINQ_WEBHOOK_SECRET,
  LINQ_BASE_URL: env.LINQ_BASE_URL,
  LUXOR_API_KEY: env.LUXOR_API_KEY,
  OPENAI_API_KEY: env.OPENAI_API_KEY,
  LLM_MODEL: env.LLM_MODEL,
  LLM_BASE_URL: env.LLM_BASE_URL,
  ROOM_SNAPSHOT_ID: env.ROOM_SNAPSHOT_ID,
  GAME_BUILDER: env.GAME_BUILDER,
  LUXOR_SECRET_POLICY: env.LUXOR_SECRET_POLICY,
  BUILD_MODEL: env.BUILD_MODEL,
  BUILD_TIMEOUT_MS: env.BUILD_TIMEOUT_MS,
  ROOM_MAX_DURATION_MS: env.ROOM_MAX_DURATION_MS,
  GAME_IDLE_MS: env.GAME_IDLE_MS,
  GAME_KEEP_MS: env.GAME_KEEP_MS,
  FREE_CREDITS_CENTS: env.FREE_CREDITS_CENTS,
  PRICE_RUNNING_PER_HOUR_CENTS: env.PRICE_RUNNING_PER_HOUR_CENTS,
  PRICE_PAUSED_PER_DAY_CENTS: env.PRICE_PAUSED_PER_DAY_CENTS,
  PRICE_RETHEME_CENTS: env.PRICE_RETHEME_CENTS,
  PRICE_FRESH_BUILD_CENTS: env.PRICE_FRESH_BUILD_CENTS,
  PRICE_REPLAY_CENTS: env.PRICE_REPLAY_CENTS,
  PLAN_SAVED_GAMES: env.PLAN_SAVED_GAMES,
  GROUP_MAX_INVITES: env.GROUP_MAX_INVITES,
  GROUP_STARTS_PER_DAY: env.GROUP_STARTS_PER_DAY,
  DEFAULT_COUNTRY_CODE: env.DEFAULT_COUNTRY_CODE,
  CREDIT_GRACE_DAYS: env.CREDIT_GRACE_DAYS,
  VM_INACTIVE_DELETE_DAYS: env.VM_INACTIVE_DELETE_DAYS,
  GAME_CPU: env.GAME_CPU,
  GAME_MEMORY_MB: env.GAME_MEMORY_MB,
  CHAT_BUILDS_PER_DAY: env.CHAT_BUILDS_PER_DAY,
  CHAT_GAMES_PER_DAY: env.CHAT_GAMES_PER_DAY,
  MAX_CONCURRENT_STARTS: env.MAX_CONCURRENT_STARTS,
  MAX_CONCURRENT_BUILDS: env.MAX_CONCURRENT_BUILDS,
  DAILY_BUILD_CAP: env.DAILY_BUILD_CAP,
  GITHUB_TOKEN: env.GITHUB_TOKEN,
  IMAGE_BAKE: env.IMAGE_BAKE,
  IMAGE_BAKE_EVERY_MS: env.IMAGE_BAKE_EVERY_MS,
  ADMIN_TOKEN: env.ADMIN_TOKEN,
  HASH_SECRET: env.HASH_SECRET,
  DEFAULT_TZ: env.DEFAULT_TZ,
  NUDGE_AFTER_DAYS: env.NUDGE_AFTER_DAYS,
  NUDGE_EVERY_DAYS: env.NUDGE_EVERY_DAYS,
  GIT_SHA: sha,
};
const envText = Object.entries(serverEnv)
  .filter(([, v]) => v !== undefined && v !== "")
  .map(([k, v]) => `${k}=${v}`)
  .join("\n");
await session.writeFile(`${HOME}/gamenight.env`, `${envText}\n`);
await run(session, `chmod 600 ${HOME}/gamenight.env`);

if (env.GAME_BUILDER === "luxor" && !env.ROOM_SNAPSHOT_ID) {
  console.log("  ⚠ GAME_BUILDER=luxor but ROOM_SNAPSHOT_ID is empty: run `pnpm snapshot:builder` first or /play will fail");
}

const unit = `[Unit]
Description=Game Night home server
After=network-online.target

[Service]
User=tenki
WorkingDirectory=${HOME}/app/apps/home
EnvironmentFile=${HOME}/gamenight.env
Environment=PATH=${nodeBin}:/usr/local/bin:/usr/bin:/bin
ExecStart=${nodeBin}/node node_modules/next/dist/bin/next start -H 0.0.0.0 -p ${PORT}
Restart=always
RestartSec=3
# The sandbox keeps no journal, so log to a file (rotated by size below).
StandardOutput=append:${HOME}/gamenight-home.log
StandardError=append:${HOME}/gamenight-home.log

[Install]
WantedBy=multi-user.target
`;
await run(
  session,
  `f=${HOME}/gamenight-home.log; [ -f $f ] && [ $(stat -c %s $f) -gt 50000000 ] && mv $f $f.1; cat > /etc/systemd/system/gamenight-home.service <<'UNIT'\n${unit}UNIT\nsystemctl daemon-reload && systemctl enable gamenight-home >/dev/null 2>&1 && systemctl restart gamenight-home`,
  { root: true },
);

// ---- 6. verify ----------------------------------------------------------------------------------------

step("Health check");
async function healthy(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}
let ok = false;
for (let i = 0; i < 60 && !ok; i++) {
  ok = await healthy(`${PUBLIC_URL}/api/health`);
  if (!ok) await new Promise((r) => setTimeout(r, 2000));
}
if (!ok) {
  const logs = await run(session, `tail -60 ${HOME}/gamenight-home.log || true`, { root: true });
  throw new Error(`Home didn't become healthy at ${PUBLIC_URL}/api/health\n${logs}`);
}
console.log("  ✓ healthy");

// Can the home sandbox reach what it needs? (Restricted networks block most domains.)
const reach = await run(
  session,
  `for u in https://api.linqapp.com/api/partner/v3/chats https://api.openai.com/v1/models ${PUBLIC_URL}/api/health; do printf '%s %s\\n' "$(curl -s -o /dev/null -m 8 -w '%{http_code}' $u || echo ERR)" $u; done`,
);
console.log("  outbound from the sandbox (any HTTP code = reachable; 000/ERR = blocked):");
for (const line of reach.split("\n")) console.log(`    ${line}`);

console.log(`\n✅ Deployed ${sha} to ${PUBLIC_URL}`);
console.log(fakeChat ? `   Fake chat: ${PUBLIC_URL}/dev/chat` : "   Text your Linq number from a group chat and say /play.");
if (networkMode === "RESTRICTED") {
  console.log("   ⚠ Restricted network: game sandboxes can't reach this URL to post results until the workspace purchases credits.");
}
