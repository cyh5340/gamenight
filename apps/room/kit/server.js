// Game Night starter: the plumbing every generated game needs. Build the game on top.
// Contract: see CONTRACT.md. Keep /healthz, the join key check, player tokens and postResults.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "socket.io";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 8080);
const ROOM_KEY = process.env.ROOM_KEY ?? "";
const HOME_URL = (process.env.HOME_URL ?? "").replace(/\/$/, "");
const ROOM_ID = process.env.ROOM_ID ?? "local";
const ROOM_SECRET = process.env.ROOM_SECRET ?? "";
export const RESULTS_URL = process.env.RESULTS_URL ?? null;

const app = express();
const http = createServer(app);
export const io = new Server(http, {
  transports: ["polling", "websocket"],
  pingInterval: 10_000,
  pingTimeout: 8_000,
  maxHttpBufferSize: 16_000,
});

// The platform polls this to shut down games nobody is playing. Keep it exactly.
app.get("/healthz", (_req, res) => res.json({ ok: true, connected: io.engine.clientsCount }));
// Everything a player would notice (title, colors, emoji cast, on-screen text, tuning)
// lives in game.config.json, so a saved game can be re-themed without touching code.
export const CONFIG = JSON.parse(readFileSync(join(here, "game.config.json"), "utf8"));
app.get("/config.json", (_req, res) => res.json(CONFIG));
app.use(express.static(join(here, "public"), { index: "index.html" }));

// Join key from the /g/:slug redirect (?k=...). Clients pass it as socket auth.
io.use((socket, next) => {
  if (ROOM_KEY && socket.handshake.auth?.k !== ROOM_KEY) return next(new Error("bad-room-key"));
  next();
});

/** Public, stable player id derived from the private localStorage token. */
export function playerIdFromToken(token) {
  return createHash("sha256").update(`gamenight:${token}`).digest("base64url").slice(0, 16);
}

let resultsSent = false;
/** Call exactly once when the game ends. Retries; never throws. */
export async function postResults(summary) {
  if (resultsSent) return;
  resultsSent = true;
  if (process.env.RESULTS_FILE) writeFileSync(process.env.RESULTS_FILE, JSON.stringify(summary));
  if (!HOME_URL || !ROOM_SECRET) return console.log("[game] results (no HOME_URL):", JSON.stringify(summary));
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      const res = await fetch(`${HOME_URL}/api/rooms/${encodeURIComponent(ROOM_ID)}/results`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ROOM_SECRET}` },
        body: JSON.stringify({ roomId: ROOM_ID, summary }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok || res.status === 409) return;
      if (res.status === 401 || res.status === 404) return;
    } catch (e) {
      console.warn(`[game] results POST failed (attempt ${attempt})`, e.message);
    }
    await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** attempt)));
  }
}

// ---- Example: minimal lobby. Replace with the real game. --------------------------
const players = new Map(); // playerId -> { id, name, connected }
let hostId = null;

function broadcast() {
  const list = [...players.values()];
  for (const s of io.sockets.sockets.values()) {
    s.emit("state", { you: s.data.playerId ?? null, hostId, players: list, resultsUrl: RESULTS_URL });
  }
}

io.on("connection", (socket) => {
  socket.on("hello", ({ token, name } = {}, ack = () => {}) => {
    if (typeof token !== "string" || token.length < 16) return ack({ ok: false, error: "Bad token" });
    const id = playerIdFromToken(token);
    let p = players.get(id);
    if (!p) {
      const clean = String(name ?? "").trim().slice(0, 20);
      if (!clean) return ack({ ok: false, error: "needs-name" });
      p = { id, name: clean, connected: true };
      players.set(id, p);
      hostId ??= id;
    }
    p.connected = true;
    socket.data.playerId = id;
    ack({ ok: true, playerId: id });
    broadcast();
  });
  socket.on("disconnect", () => {
    const p = players.get(socket.data.playerId);
    if (p) p.connected = false;
    broadcast();
  });
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  http.listen(PORT, "0.0.0.0", () => console.log(`[game] listening on :${PORT}`));
}
export { app, http };
