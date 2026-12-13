// The rules every generated game must follow. They come from what a Luxor sandbox can and
// can't do (luxor.ai/docs/sandbox/sessions: lifetime, port exposure, preview capacity,
// restricted network, /tmp) plus what Game Night needs (join key, results callback).
// The Linq agent designs within these limits; the Luxor agent builds against them.

export const GAME_PORT = 8080;
export const GAME_DIR = "/home/tenki/game";
export const KIT_DIR = "/home/tenki/kit";

/** Short form for the Linq agent's design prompt. */
export const SANDBOX_LIMITS = `
- The game runs as ONE Node.js process inside a small Linux VM (2 vCPU, 4 GB) with ONE exposed HTTP port. Phones reach it through a single HTTPS preview URL; client and server share that origin.
- Played on phones in iOS Safari, opened from an iMessage link, by 1-16 players (sized to the chat: 1 for a 1:1 text). No app, no account: players type a display name.
- Realtime over Socket.IO (long-polling first, then WebSocket). The preview port allows ~256 concurrent connections and the WebSocket limit is undocumented, so keep network traffic light. Games are always VISUAL (a <canvas> you tap/drag/swipe/draw on, with smooth 60fps animation running locally on each phone), never text-based. Two styles fit:
  - ARCADE: an action mini-game (tap, dodge, catch, aim, stack, race the clock...) that every player plays AT THE SAME TIME on their own phone. Phones send only score/progress updates to the server (at most ~5 per second); the server runs the round clock and pushes a live shared leaderboard, then ranks the round. Several short rounds make a game. Solo: levels/targets/timer instead of opponents.
  - PARTY: round-based visual play where players affect each other: draw-and-guess (send the finished drawing's strokes once, guessers tap one of several options), memory/spot-it races, reaction duels, pixel reveals. Small messages per action, then a reveal and scores each round.
- Not possible: syncing positions or physics BETWEEN players in real time (no shared-world action like a multiplayer shooter or pong), voice/video.
- The VM has almost no outbound internet at runtime: no external APIs, no CDNs, no image/AI generation at play time. All content must be written into the game or come from what players type.
- The VM lives at most ~4 hours; a game should take 5-20 minutes.
- The build is done by a coding agent in a few minutes, so the design must be buildable in plain JavaScript in one sitting: simple rules, 3-6 screens.
`.trim();

/** Full build contract, written into the sandbox as CONTRACT.md for the Luxor agent. */
export const BUILD_CONTRACT = `# Game Night build contract

You are building a visual, interactive web game that people play on their phones after tapping a link in an iMessage chat. BUILD_PROMPT.md says how many players it is for (1 = solo). Your working directory is ${GAME_DIR}. It already contains a working starter (copied from ${KIT_DIR}): an Express + Socket.IO server with the required plumbing (health check, join key, player tokens, results callback) and a tiny client. Build the game ON TOP of the starter. Keep its plumbing intact.

## Hard limits (Luxor sandbox)
${SANDBOX_LIMITS}

## Must
1. \`npm start\` runs the server: plain Node.js (ESM, no build step, no TypeScript). Listen on 0.0.0.0:$PORT (default ${GAME_PORT}).
2. Serve the client from the same server with RELATIVE URLs only (the public hostname is unknown at build time). Use the Socket.IO client the server already serves at /socket.io/socket.io.js. No CDN links, no external fonts or images (emoji and CSS are fine).
3. Use only the packages already in node_modules (express, socket.io). Don't npm install anything.
4. GET /healthz returns 200 JSON {"ok":true,"connected":<number of connected sockets>} (starter already does; the platform uses it to shut down games nobody is playing, so keep it exactly).
5. Join key: socket handshake must carry auth.k === process.env.ROOM_KEY when ROOM_KEY is set (starter already enforces it; the client reads ?k= from the URL and keeps it in localStorage).
6. Identity: each phone keeps a random token in localStorage (use crypto.getRandomValues, NOT crypto.randomUUID, which fails on plain http). Reconnecting with the same token gets the same seat, score, and the full current state. Handle phones going to the background (reconnect on visibilitychange).
7. Server-authoritative: all state and timers live on the server; clients only render the state for their player and send actions. One idle player must never block a round (server timers auto-advance). Never send hidden info (e.g. secret answers, who wrote what) to clients before the reveal.
8. Host = first player to join. The host starts the game, can skip a stalled phase, and can remove a player. Late joiners after the start may watch.
   Player count: the game must be fully playable with exactly the planned number of players from BUILD_PROMPT.md, and must never require more. With 1 planned player it is a SOLO game: the player taps Start and plays immediately (no "waiting for players" screen), and it ends with standings containing that one player. If more people than planned open the link, let them play too when that's easy, or watch.
9. Mobile-first UI: 17px+ text, 52px+ tap targets, works in light and dark mode (prefers-color-scheme), no horizontal scrolling, safe-area insets. Fun, festive, readable.
   VISUAL, NOT TEXT: the main play happens on a full-viewport <canvas>: touch controls first (mouse/keyboard as a bonus), no page scrolling or zoom while playing (touch-action: none on the canvas), drawn with shapes/emoji/canvas text only (no image files), animated with requestAnimationFrame timed by the frame timestamp. HTML is fine for the name entry, lobby, round intros and results, but the game itself is played on the canvas. Never build a game whose core is typing or reading sentences. Keep a small HUD at the top (score, time left, and with 2+ players a live mini-leaderboard).
   Networking: send score/progress updates throttled to <=5 per second and other actions as small messages; never stream positions every frame. The server clamps impossible scores and decides rankings when its round clock ends. If a phone goes to the background mid-round, that player just stops scoring; on return they rejoin the current round or wait for the next one.
10. Persist nothing under /tmp. Keep everything in memory (optionally snapshot to ${GAME_DIR}/state.json).
11. When the game ends, call the starter's \`postResults(summary)\` exactly once. Summary shape:
    {"kind":"generated","title":string,"theme":string|null,"playerCount":number,"roundsPlayed":number,
     "standings":[{"playerId":string,"name":string,"score":number,"rank":number}],   // best first, ties share rank
     "awards":[{"key":"winner","label":"Winner","name":string,"detail":string}, ...], // include a "winner" award
     "bestLine":{"text":string,"author":string,"votes":number}|null,
     "startedAt":number|null,"endedAt":number|null}
    The final screen shows standings and a button linking to process.env.RESULTS_URL (if set).
12. Content comes only from the game itself and what players type into it. Keep it friendly; no slurs, no sexual content.
13. Write \`selftest.mjs\` and an npm script \`"selftest": "node selftest.mjs"\` that starts the server on a random port, connects as many bot players as BUILD_PROMPT.md plans (at least 1; if that's 1, also run a 3-bot game to prove extra joiners don't break it) with socket.io-client (already in node_modules), plays a COMPLETE game to the end through the real socket protocol (use short timers via an env var if needed; bots send the score updates/actions a real player's canvas would send), asserts that a results summary matching the shape above was produced, then exits 0. Also syntax-check every client .js file (e.g. \`node --check public/*.js\`). Run it and iterate until it passes.

## Customization (games are saved and re-themed for other people; the platform checks this)
14. Everything a player would notice lives in \`game.config.json\` (the starter has one): \`title\`, \`tagline\`, \`palette\` (colors), \`cast\` (the emoji for every character/object on screen), \`copy\` (every piece of on-screen text: buttons, instructions, round intros, award names, game-over lines), and \`tuning\` (numbers that change how it feels: rounds, roundSeconds, speeds, spawn rates, target sizes...). Add keys freely, and describe each top-level key in \`_describe\`.
15. Code reads all of that from the config (server: the starter's \`CONFIG\` export; client: \`fetch("/config.json")\`). Never hard-code the title, colors, emoji or on-screen text in code; the platform rejects a game whose client files contain the config's title. Clamp tuning values to safe ranges so any reasonable config works (e.g. rounds 1-10, roundSeconds 10-120). Keep the starter's browser tab title format, \`<config title> · Game Night\`: the project is Game Night and every game carries the brand.
16. Someone will later swap in a different config to make this game theirs (new title, colors, cast, wording and tuning) without changing code, so make the config expressive: e.g. if the game has "falling ornaments", the ornament emoji, its name in the copy, and its fall speed are all config.

## Presence protocol (the platform checks this before deploying with 3 test players, whatever the planned player count; keep it exactly)
- Client -> server: \`hello\` with \`{ token, name }\` and an ack callback. The ack is \`{ ok: true, playerId }\` once seated (\`{ ok: false, error: "needs-name" }\` if a new token sends no name).
- Server -> client: a \`state\` event sent to EVERY connected socket whenever anyone joins, leaves or anything changes. Its payload is an object that always includes \`players\`: an array with one entry \`{ id, name, ... }\` per seated player (everyone, not just you), plus \`you\` (your playerId) and \`hostId\`. Every phone must show everyone else who joined.
- A wrong or missing ROOM_KEY must be refused at the handshake.
The starter already does all of this; extend the state payload with your game's fields rather than replacing it.

## Done means
\`npm run selftest\` exits 0 and \`npm start\` serves the game. Do not start a long-running server yourself at the end; the platform starts it.
`.trim();


/**
 * Platform-owned acceptance check, written fresh into the kit at check time (the build agent
 * can't edit it). Starts the game on its own port, seats 3 players with different tokens, and
 * requires each player's latest state to list all 3. A 4th socket with a wrong key must be refused.
 */
export const ACCEPTANCE_SCRIPT = String.raw`
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { io } from "socket.io-client";

const PORT = 8090, KEY = "acceptance-key-123";
const gameDir = process.argv[2];
const server = spawn("node", ["server.js"], { cwd: gameDir, env: { ...process.env, PORT: String(PORT), ROOM_KEY: KEY, HOME_URL: "", RESULTS_URL: "" }, stdio: ["ignore", "inherit", "inherit"] });
const fail = (msg) => { console.error("ACCEPTANCE FAIL: " + msg); server.kill(); process.exit(1); };
const timer = setTimeout(() => fail("timed out after 25s"), 25000);
const url = "http://127.0.0.1:" + PORT;

async function up() {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(url + "/healthz")).ok) return; } catch {} await new Promise((r) => setTimeout(r, 250)); }
  fail("/healthz never answered");
}

function player(n) {
  return new Promise((resolve) => {
    const s = io(url, { auth: { k: KEY }, transports: ["polling", "websocket"], forceNew: true });
    const p = { name: "Tester" + n, latest: null, socket: s };
    s.on("state", (st) => { p.latest = st; });
    s.on("connect_error", (e) => fail(p.name + " could not connect: " + e.message));
    s.on("connect", () => s.emit("hello", { token: "acceptance-token-" + n + "-abcdef", name: p.name }, (ack) => {
      if (!ack || ack.ok !== true || !ack.playerId) fail(p.name + " hello ack was " + JSON.stringify(ack));
      p.id = ack.playerId; resolve(p);
    }));
  });
}

await up();
const ps = [];
for (let n = 1; n <= 3; n++) ps.push(await player(n));
const names = ps.map((p) => p.name);
const deadline = Date.now() + 5000;
for (;;) {
  const ok = ps.every((p) => {
    const list = p.latest && Array.isArray(p.latest.players) ? p.latest.players : null;
    return list && names.every((nm) => list.some((x) => x && x.name === nm));
  });
  if (ok) break;
  if (Date.now() > deadline) fail("players don't all see each other. Latest states: " + JSON.stringify(ps.map((p) => ({ player: p.name, players: p.latest && p.latest.players }))).slice(0, 1500));
  await new Promise((r) => setTimeout(r, 200));
}
const fileConfig = JSON.parse(readFileSync(join(gameDir, "game.config.json"), "utf8"));
const served = await (await fetch(url + "/config.json")).json().catch(() => null);
if (!served || typeof served.title !== "string" || served.title !== fileConfig.title) fail("/config.json must serve game.config.json (got " + JSON.stringify(served && served.title) + ")");
for (const f of readdirSync(join(gameDir, "public"))) {
  if (!/\.(js|html|mjs)$/.test(f)) continue;
  if (readFileSync(join(gameDir, "public", f), "utf8").includes(fileConfig.title)) fail("public/" + f + " hard-codes the title '" + fileConfig.title + "'; read it from /config.json");
}
const health = await (await fetch(url + "/healthz")).json().catch(() => null);
if (!health || health.ok !== true || typeof health.connected !== "number" || health.connected < 3) fail("/healthz must return {ok:true, connected:<sockets>}; got " + JSON.stringify(health));
const bad = io(url, { auth: { k: "wrong-key" }, transports: ["polling"], forceNew: true });
await new Promise((resolve) => {
  bad.on("connect", () => fail("a socket with the wrong room key was accepted"));
  bad.on("connect_error", () => resolve());
  setTimeout(resolve, 3000);
});
console.log("ACCEPTANCE PASS: 3 players see each other; config served, not hard-coded; healthz reports connections; wrong key refused");
clearTimeout(timer); for (const p of ps) p.socket.close(); bad.close(); server.kill(); process.exit(0);
`;
