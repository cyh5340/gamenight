// Plays complete games through the real socket protocol: once solo, once with 3 bots.
// Bots send the score updates a real phone's canvas would. Then syntax-checks the client.
import { spawn, execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { io } from "socket.io-client";

const here = dirname(fileURLToPath(import.meta.url));
const fail = (msg) => { console.error(`SELFTEST FAIL: ${msg}`); process.exit(1); };

for (const f of readdirSync(join(here, "public"))) {
  if (f.endsWith(".js")) execFileSync(process.execPath, ["--check", join(here, "public", f)], { stdio: "inherit" });
}

async function playGame(botCount, port) {
  const resultsFile = join(here, `selftest-${botCount}.json`);
  rmSync(resultsFile, { force: true });
  const server = spawn(process.execPath, ["server.js"], {
    cwd: here,
    env: { ...process.env, PORT: String(port), GAME_FAST: "1", ROOM_KEY: "", HOME_URL: "", RESULTS_FILE: resultsFile },
    stdio: ["ignore", "ignore", "inherit"],
  });
  try {
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; ; i++) {
      try { if ((await fetch(`${url}/healthz`)).ok) break; } catch {}
      if (i > 60) fail("server never answered /healthz");
      await new Promise((r) => setTimeout(r, 100));
    }
    const bots = await Promise.all(
      Array.from({ length: botCount }, (_, i) => new Promise((resolve) => {
        const s = io(url, { transports: ["polling", "websocket"], forceNew: true });
        const bot = { s, latest: null, n: i, ghostsSeen: new Set() };
        s.on("ghosts", (g) => { for (const id of Object.keys(g)) bot.ghostsSeen.add(id); });
        s.on("state", (st) => {
          bot.latest = st;
          if (st.phase === "play" && bot.playedRound !== st.round) {
            bot.playedRound = st.round;
            const score = 10 * (i + 1) + st.round;
            // Ghosts: every bot moves; the third one has "let others see me" switched off.
            if (i === 2) s.emit("prefs", { share: false });
            for (let k = 1; k <= 6; k++) setTimeout(() => s.emit("pos", { round: st.round, x: 0.1 * k, y: 0.5, k: "a" }), k * 80);
            s.emit("score", { round: st.round, value: score });
            // The first bot finishes early, like a player who crashed out.
            if (i === 0) setTimeout(() => s.emit("done", { round: st.round, value: score + 1 }), 50);
          }
        });
        s.on("connect", () => s.emit("hello", { token: `selftest-token-${i}-abcdefgh`, name: `Bot${i + 1}` }, (ack) => {
          if (!ack?.ok) fail(`hello ack ${JSON.stringify(ack)}`);
          resolve(bot);
        }));
      })),
    );
    await new Promise((r) => setTimeout(r, 300));
    for (const b of bots) if (b.latest?.players?.length !== botCount) fail(`bot sees ${b.latest?.players?.length} players, expected ${botCount}`);
    // Whoever joined first is the host (bots join concurrently).
    const host = bots.find((b) => b.latest?.you && b.latest.you === b.latest.hostId);
    if (!host) fail("nobody is the host");
    host.s.emit("start");
    const deadline = Date.now() + 30_000;
    while (!existsSync(resultsFile)) {
      if (Date.now() > deadline) fail(`${botCount}-player game never finished (phase ${bots[0].latest?.phase}, round ${bots[0].latest?.round})`);
      await new Promise((r) => setTimeout(r, 100));
    }
    const summary = JSON.parse(readFileSync(resultsFile, "utf8"));
    if (summary.kind !== "generated" || summary.standings.length !== botCount) fail(`bad summary ${JSON.stringify(summary)}`);
    if (!summary.awards.some((a) => a.key === "winner")) fail("no winner award");
    if (botCount > 1 && summary.standings[0].name !== `Bot${botCount}`) fail(`wrong winner ${summary.standings[0].name}`);
    if (botCount === 3) {
      // The bot at index 2 doesn't share: others see bot 1's ghost but never bot 2's.
      const id = (b) => b.latest.you;
      if (!bots[0].ghostsSeen.has(id(bots[1]))) fail("players don't see each other's ghosts");
      if (bots.some((b) => b.ghostsSeen.has(id(bots[2])))) fail("a player who turned off 'let others see me' was still shown");
    }
    for (const b of bots) b.s.close();
    rmSync(resultsFile, { force: true });
    console.log(`selftest: ${botCount}-player game OK (${summary.roundsPlayed} rounds, winner ${summary.standings[0].name})`);
  } finally {
    server.kill();
  }
}

const base = 20000 + Math.floor(Math.random() * 20000);
await playGame(1, base);
await playGame(3, base + 1);
console.log("SELFTEST PASS");
process.exit(0);
