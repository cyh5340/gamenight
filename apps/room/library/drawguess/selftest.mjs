// Plays complete draw-and-guess games through the real socket protocol (2 and 3 bots):
// the drawer sends strokes, guessers tap options. Then syntax-checks the client.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { io } from "socket.io-client";

const here = dirname(fileURLToPath(import.meta.url));
const fail = (msg) => { console.error(`SELFTEST FAIL: ${msg}`); process.exit(1); };
for (const f of readdirSync(join(here, "public"))) if (f.endsWith(".js")) execFileSync(process.execPath, ["--check", join(here, "public", f)], { stdio: "inherit" });

async function playGame(botCount, port) {
  const resultsFile = join(here, `selftest-${botCount}.json`);
  rmSync(resultsFile, { force: true });
  const server = spawn(process.execPath, ["server.js"], { cwd: here, env: { ...process.env, PORT: String(port), GAME_FAST: "1", ROOM_KEY: "", HOME_URL: "", RESULTS_FILE: resultsFile }, stdio: ["ignore", "ignore", "inherit"] });
  try {
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; ; i++) {
      try { if ((await fetch(`${url}/healthz`)).ok) break; } catch {}
      if (i > 60) fail("server never answered /healthz");
      await new Promise((r) => setTimeout(r, 100));
    }
    let strokesSeen = 0;
    const bots = await Promise.all(Array.from({ length: botCount }, (_, i) => new Promise((resolve) => {
      const s = io(url, { transports: ["polling", "websocket"], forceNew: true });
      const bot = { s, latest: null };
      s.on("stroke", () => strokesSeen++);
      s.on("state", (st) => {
        bot.latest = st;
        if (st.phase !== "draw") return;
        if (st.you === st.drawerId) {
          if (!st.word) fail("drawer didn't get the word");
          if (bot.drewTurn !== st.turn) { bot.drewTurn = st.turn; s.emit("stroke", { c: 1, w: 10, p: [100, 100, 500, 500, 900, 120] }); }
        } else {
          if (st.word) fail("a guesser was sent the secret word");
          if (st.options.length !== 4) fail(`guesser got ${st.options.length} options`);
          if (!st.myGuess && bot.guessTurn !== st.turn) { bot.guessTurn = st.turn; setTimeout(() => s.emit("guess", { choice: st.options[i % 4] }), 30); }
        }
      });
      s.on("connect", () => s.emit("hello", { token: `selftest-token-${i}-abcdefgh`, name: `Bot${i + 1}` }, (ack) => (ack?.ok ? resolve(bot) : fail(`hello ${JSON.stringify(ack)}`))));
    })));
    await new Promise((r) => setTimeout(r, 300));
    for (const b of bots) if (b.latest?.players?.length !== botCount) fail(`bot sees ${b.latest?.players?.length} players`);
    // Whoever joined first is the host (bots join concurrently).
    const host = bots.find((b) => b.latest?.you && b.latest.you === b.latest.hostId);
    if (!host) fail("nobody is the host");
    host.s.emit("start");
    const deadline = Date.now() + 30_000;
    while (!existsSync(resultsFile)) {
      if (Date.now() > deadline) fail(`${botCount}-player game never finished (phase ${bots[0].latest?.phase})`);
      await new Promise((r) => setTimeout(r, 100));
    }
    const summary = JSON.parse(readFileSync(resultsFile, "utf8"));
    if (summary.standings.length !== botCount || !summary.awards.some((a) => a.key === "winner")) fail(`bad summary ${JSON.stringify(summary)}`);
    if (strokesSeen === 0) fail("guessers never received the drawing");
    for (const b of bots) b.s.close();
    rmSync(resultsFile, { force: true });
    console.log(`selftest: ${botCount}-player game OK (${summary.roundsPlayed} turns, winner ${summary.standings[0].name})`);
  } finally {
    server.kill();
  }
}

const base = 20000 + Math.floor(Math.random() * 20000);
await playGame(2, base);
await playGame(3, base + 1);
console.log("SELFTEST PASS");
process.exit(0);
