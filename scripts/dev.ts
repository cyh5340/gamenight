// One command for local development: `pnpm dev`
// - starts the home server (bot + pages + scheduler) on :3000, reachable on your LAN
// - rooms run as local processes (LocalRoomProvider) on :8100+
// - without a LINQ_API_KEY it runs in fake-chat mode; open the printed URL on your phone
//
// Reads config from .env at the repo root if present.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import qrcode from "qrcode-terminal";

const root = resolve(import.meta.dirname, "..");
if (existsSync(resolve(root, ".env"))) process.loadEnvFile(resolve(root, ".env"));

function lanIp(): string {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  }
  return "localhost";
}

const ip = lanIp();
const port = Number(process.env.PORT ?? 3000);
// .env's PUBLIC_URL is the deployed cloud URL (written by deploy:home); local dev uses the LAN.
const publicUrl = process.env.DEV_PUBLIC_URL || `http://${ip}:${port}`;
const fake = process.env.FAKE_CHAT || (process.env.LINQ_API_KEY ? "0" : "1");

const env = {
  ...process.env,
  PORT: String(port),
  PUBLIC_URL: publicUrl,
  INTERNAL_URL: `http://127.0.0.1:${port}`,
  ROOM_PUBLIC_HOST: process.env.ROOM_PUBLIC_HOST || ip,
  // Local dev never builds on Luxor unless asked (DEV_GAME_BUILDER=luxor).
  GAME_BUILDER: process.env.DEV_GAME_BUILDER || "local",
  FAKE_CHAT: fake,
  HASH_SECRET: process.env.HASH_SECRET || "dev-hash-secret",
};

const child = spawn("pnpm", ["--filter", "@gamenight/home", "exec", "next", "dev", "-H", "0.0.0.0", "-p", String(port)], {
  cwd: root,
  env,
  stdio: "inherit",
});

setTimeout(() => {
  const target = fake === "1" ? `${publicUrl}/dev/chat` : publicUrl;
  console.log("\n🎄 Game Night dev");
  console.log(`   ${fake === "1" ? "Fake chat" : "Home"}: ${target}`);
  console.log(`   Rooms:     local processes on http://${ip}:8100+`);
  console.log("   Scan to open on your phone (same Wi-Fi):\n");
  qrcode.generate(target, { small: true });
}, 2500);

for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 0));
