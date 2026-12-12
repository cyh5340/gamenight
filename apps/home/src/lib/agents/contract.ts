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
- Live multiplayer for 3-16 players on phones in iOS Safari, opened from an iMessage link. No app, no account: players type a display name.
- Realtime over Socket.IO (long-polling first, then WebSocket). The preview port allows ~256 concurrent connections and the WebSocket limit is undocumented, so keep traffic light: phase-based rounds, no twitch/physics/60fps games, no voice/video.
- The VM has almost no outbound internet at runtime: no external APIs, no CDNs, no image/AI generation at play time. All content must be written into the game or come from what players type.
- The VM lives at most ~4 hours; a game should take 5-20 minutes.
- The build is done by a coding agent in a few minutes, so the design must be buildable in plain JavaScript in one sitting: simple rules, 3-6 screens.
`.trim();

/** Full build contract, written into the sandbox as CONTRACT.md for the Luxor agent. */
export const BUILD_CONTRACT = `# Game Night build contract

You are building a live multiplayer party game that friends play on their phones after tapping a link in an iMessage group chat. Your working directory is ${GAME_DIR}. It already contains a working starter (copied from ${KIT_DIR}): an Express + Socket.IO server with the required plumbing (health check, join key, player tokens, results callback) and a tiny client. Build the game ON TOP of the starter. Keep its plumbing intact.

## Hard limits (Luxor sandbox)
${SANDBOX_LIMITS}

## Must
1. \`npm start\` runs the server: plain Node.js (ESM, no build step, no TypeScript). Listen on 0.0.0.0:$PORT (default ${GAME_PORT}).
2. Serve the client from the same server with RELATIVE URLs only (the public hostname is unknown at build time). Use the Socket.IO client the server already serves at /socket.io/socket.io.js. No CDN links, no external fonts or images (emoji and CSS are fine).
3. Use only the packages already in node_modules (express, socket.io). Don't npm install anything.
4. GET /healthz returns 200 JSON {"ok":true} (starter already does).
5. Join key: socket handshake must carry auth.k === process.env.ROOM_KEY when ROOM_KEY is set (starter already enforces it; the client reads ?k= from the URL and keeps it in localStorage).
6. Identity: each phone keeps a random token in localStorage (use crypto.getRandomValues, NOT crypto.randomUUID, which fails on plain http). Reconnecting with the same token gets the same seat, score, and the full current state. Handle phones going to the background (reconnect on visibilitychange).
7. Server-authoritative: all state and timers live on the server; clients only render the state for their player and send actions. One idle player must never block a round (server timers auto-advance). Never send hidden info (e.g. secret answers, who wrote what) to clients before the reveal.
8. Host = first player to join. The host starts the game, can skip a stalled phase, and can remove a player. Late joiners after the start may watch.
9. Mobile-first UI: 17px+ text, 52px+ tap targets, works in light and dark mode (prefers-color-scheme), no horizontal scrolling, safe-area insets. Fun, festive, readable.
10. Persist nothing under /tmp. Keep everything in memory (optionally snapshot to ${GAME_DIR}/state.json).
11. When the game ends, call the starter's \`postResults(summary)\` exactly once. Summary shape:
    {"kind":"generated","title":string,"theme":string|null,"playerCount":number,"roundsPlayed":number,
     "standings":[{"playerId":string,"name":string,"score":number,"rank":number}],   // best first, ties share rank
     "awards":[{"key":"winner","label":"Winner","name":string,"detail":string}, ...], // include a "winner" award
     "bestLine":{"text":string,"author":string,"votes":number}|null,
     "startedAt":number|null,"endedAt":number|null}
    The final screen shows standings and a button linking to process.env.RESULTS_URL (if set).
12. Content comes only from the game itself and what players type into it. Keep it friendly; no slurs, no sexual content.
13. Write \`selftest.mjs\` and an npm script \`"selftest": "node selftest.mjs"\` that starts the server on a random port, connects at least 3 bot players with socket.io-client (already in node_modules), plays a COMPLETE game to the end through the real socket protocol (use short timers via an env var if needed), asserts that a results summary matching the shape above was produced, then exits 0. Run it and iterate until it passes.

## Done means
\`npm run selftest\` exits 0 and \`npm start\` serves the game. Do not start a long-running server yourself at the end; the platform starts it.
`.trim();
