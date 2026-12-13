// Game Night arcade engine: everything except the mini-game itself.
// Lobby -> rounds (everyone plays the same seeded round at once on their own phone, sending
// score updates) -> live leaderboard -> results. The mini-game is public/game.js; everything a
// player reads or sees (title, colors, emoji, wording, tuning) is game.config.json.
// Contract: same plumbing as the starter kit (healthz, join key, player tokens, postResults).

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
const RESULTS_URL = process.env.RESULTS_URL || null;
/** Selftests run whole games in a second or two. */
const FAST = process.env.GAME_FAST === "1";

export const CONFIG = JSON.parse(readFileSync(join(here, "game.config.json"), "utf8"));
const META = existsSync(join(here, "meta.json")) ? JSON.parse(readFileSync(join(here, "meta.json"), "utf8")) : {};

const num = (v, lo, hi, dflt) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : dflt);
const ROUNDS = num(CONFIG.tuning?.rounds, 1, 10, 3);
const ROUND_MS = FAST ? 1200 : num(CONFIG.tuning?.roundSeconds, 10, 120, 30) * 1000;
const INTRO_MS = FAST ? 200 : 3500;
const BETWEEN_MS = FAST ? 200 : 6000;
/** The most a real player could score per second in this mini-game (anti-cheat clamp). */
const MAX_PER_SEC = num(META.maxScorePerSecond, 1, 100000, 100);
const ROUND_CAP = Math.ceil(MAX_PER_SEC * (ROUND_MS / 1000)) + 50;

const app = express();
const http = createServer(app);
const io = new Server(http, { transports: ["polling", "websocket"], pingInterval: 10_000, pingTimeout: 8_000, maxHttpBufferSize: 16_000 });

app.get("/healthz", (_req, res) => res.json({ ok: true, connected: io.engine.clientsCount }));
app.get("/config.json", (_req, res) => res.json(CONFIG));
app.use(express.static(join(here, "public"), { index: "index.html" }));

io.use((socket, next) => {
  if (ROOM_KEY && socket.handshake.auth?.k !== ROOM_KEY) return next(new Error("bad-room-key"));
  next();
});

function playerIdFromToken(token) {
  return createHash("sha256").update(`gamenight:${token}`).digest("base64url").slice(0, 16);
}

let resultsSent = false;
async function postResults(summary) {
  if (resultsSent) return;
  resultsSent = true;
  if (process.env.RESULTS_FILE) writeFileSync(process.env.RESULTS_FILE, JSON.stringify(summary));
  if (!HOME_URL || !ROOM_SECRET) return console.log("[game] results:", JSON.stringify(summary));
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      const res = await fetch(`${HOME_URL}/api/rooms/${encodeURIComponent(ROOM_ID)}/results`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ROOM_SECRET}` },
        body: JSON.stringify({ roomId: ROOM_ID, summary }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok || res.status === 409 || res.status === 401 || res.status === 404) return;
    } catch (e) {
      console.warn(`[game] results POST failed (attempt ${attempt})`, e.message);
    }
    await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** attempt)));
  }
}

// ---- game state (all on the server) ----------------------------------------------------

/**
 * playerId -> { id, name, connected, total, roundScore, done, playing, rounds: number[],
 *               share, pos, posAt, tauntAt }
 * share: the player lets others see their ghost (their choice, from the settings checkbox).
 */
const players = new Map();
let hostId = null;
let phase = "lobby"; // lobby | intro | play | between | over
let round = 0;
let seed = 1;
let phaseEndsAt = 0;
let phaseTimer = null;
let startedAt = null;
let lastRound = null; // [{ id, name, score }] best first
let final = null; // { standings, awards }

function standings(by) {
  const list = [...players.values()].filter((p) => p.playing || p.total > 0).sort((a, b) => by(b) - by(a));
  let rank = 0;
  let prev = null;
  return list.map((p, i) => {
    if (by(p) !== prev) rank = i + 1;
    prev = by(p);
    return { playerId: p.id, name: p.name, score: by(p), rank };
  });
}

function publicPlayers() {
  return [...players.values()].map((p) => ({ id: p.id, name: p.name, connected: p.connected, total: p.total, roundScore: p.roundScore, done: p.done, playing: p.playing }));
}

let broadcastQueued = false;
/** Everyone gets the full state on every change (coalesced to ~5/s during play). */
function broadcast(now = false) {
  if (!now) {
    if (broadcastQueued) return;
    broadcastQueued = true;
    return void setTimeout(() => ((broadcastQueued = false), broadcast(true)), 200);
  }
  const msLeft = Math.max(0, phaseEndsAt - Date.now());
  const shared = { hostId, players: publicPlayers(), phase, round, rounds: ROUNDS, seed, msLeft, roundMs: ROUND_MS, lastRound, final, resultsUrl: RESULTS_URL };
  for (const s of io.sockets.sockets.values()) s.emit("state", { ...shared, you: s.data.playerId ?? null });
}

function setPhase(next, ms, then) {
  clearTimeout(phaseTimer);
  phase = next;
  phaseEndsAt = ms ? Date.now() + ms : 0;
  if (ms && then) phaseTimer = setTimeout(then, ms);
  broadcast(true);
}

function startGame() {
  for (const p of players.values()) {
    p.total = 0;
    p.rounds = [];
    p.playing = p.connected;
  }
  final = null;
  lastRound = null;
  round = 0;
  startedAt = Date.now();
  nextRound();
}

function nextRound() {
  round += 1;
  seed = (Math.random() * 2 ** 31) | 0;
  for (const p of players.values()) {
    // Late joiners play from the next round on.
    if (p.connected) p.playing = true;
    p.roundScore = 0;
    p.done = !p.playing;
  }
  setPhase("intro", INTRO_MS, () => setPhase("play", ROUND_MS, endRound));
}

function endRound() {
  if (phase !== "play") return;
  for (const p of players.values()) {
    if (!p.playing) continue;
    p.total += p.roundScore;
    p.rounds.push(p.roundScore);
  }
  lastRound = standings((p) => p.roundScore).map(({ playerId, name, score }) => ({ id: playerId, name, score }));
  if (round >= ROUNDS) return endGame();
  setPhase("between", BETWEEN_MS, nextRound);
}

function endGame() {
  const table = standings((p) => p.total);
  const awards = [];
  const copy = CONFIG.copy?.awards ?? {};
  if (table[0]) awards.push({ key: "winner", label: copy.winner ?? "Winner", name: table[0].name, detail: `${table[0].score}` });
  const played = [...players.values()].filter((p) => p.rounds?.length);
  const best = played.map((p) => ({ p, s: Math.max(...p.rounds) })).sort((a, b) => b.s - a.s)[0];
  if (best && played.length > 1) awards.push({ key: "best_round", label: copy.bestRound ?? "Best round", name: best.p.name, detail: `${best.s}` });
  const climb = played.filter((p) => p.rounds.length > 1).map((p) => ({ p, d: p.rounds.at(-1) - p.rounds[0] })).sort((a, b) => b.d - a.d)[0];
  if (climb && climb.d > 0) awards.push({ key: "most_improved", label: copy.mostImproved ?? "Most improved", name: climb.p.name, detail: `+${climb.d}` });
  final = { standings: table, awards };
  setPhase("over", 0);
  void postResults({
    kind: "generated",
    title: CONFIG.title,
    theme: CONFIG.tagline ?? null,
    playerCount: table.length,
    roundsPlayed: round,
    standings: table,
    awards,
    bestLine: null,
    startedAt,
    endedAt: Date.now(),
  });
}

function maybeEndEarly() {
  if (phase !== "play") return;
  const active = [...players.values()].filter((p) => p.playing && p.connected);
  if (active.length > 0 && active.every((p) => p.done)) endRound();
}

// ---- ghosts and reactions (purely visual: they never affect scores) -------------------------

/** Where everyone who shares is, 10 times a second, only while a round is being played. */
const GHOST_MS = 100;
setInterval(() => {
  if (phase !== "play") return;
  const now = Date.now();
  const ghosts = {};
  for (const p of players.values()) {
    if (p.connected && p.share && p.pos && now - p.posAt < 1000) ghosts[p.id] = p.pos;
  }
  // Volatile: a phone that's behind skips stale positions instead of queueing them.
  if (Object.keys(ghosts).length) io.volatile.emit("ghosts", ghosts);
}, GHOST_MS).unref();

const DEFAULT_TAUNTS = ["😂", "🔥", "😱", "👏"];
const TAUNTS = new Set(Array.isArray(CONFIG.cast?.taunts) && CONFIG.cast.taunts.length ? CONFIG.cast.taunts.slice(0, 6) : DEFAULT_TAUNTS);

io.on("connection", (socket) => {
  socket.on("hello", ({ token, name } = {}, ack = () => {}) => {
    if (typeof token !== "string" || token.length < 16 || token.length > 200) return ack({ ok: false, error: "Bad token" });
    const id = playerIdFromToken(token);
    let p = players.get(id);
    if (!p) {
      const clean = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 20);
      if (!clean) return ack({ ok: false, error: "needs-name" });
      if (players.size >= 16) return ack({ ok: false, error: "full" });
      p = { id, name: clean, connected: true, total: 0, roundScore: 0, done: true, playing: false, rounds: [], share: true, pos: null, posAt: 0, tauntAt: 0 };
      players.set(id, p);
    }
    p.connected = true;
    hostId ??= id;
    socket.data.playerId = id;
    ack({ ok: true, playerId: id });
    broadcast(true);
  });

  const me = () => players.get(socket.data.playerId);
  const isHost = () => socket.data.playerId && socket.data.playerId === hostId;

  socket.on("start", () => {
    if (!isHost() || (phase !== "lobby" && phase !== "over")) return;
    startGame();
  });
  socket.on("score", ({ round: r, value } = {}) => {
    const p = me();
    if (!p || phase !== "play" || r !== round || !p.playing || p.done) return;
    const v = Math.round(Number(value));
    if (!Number.isFinite(v)) return;
    p.roundScore = Math.max(0, Math.min(ROUND_CAP, v));
    broadcast();
  });
  socket.on("done", ({ round: r, value } = {}) => {
    const p = me();
    if (!p || phase !== "play" || r !== round || !p.playing) return;
    const v = Math.round(Number(value));
    if (Number.isFinite(v)) p.roundScore = Math.max(0, Math.min(ROUND_CAP, v));
    p.done = true;
    broadcast(true);
    maybeEndEarly();
  });
  // The player's own choice: share their ghost with others or not.
  socket.on("prefs", ({ share } = {}) => {
    const p = me();
    if (!p) return;
    p.share = share !== false;
    if (!p.share) p.pos = null;
  });
  // Where my character (or my finger) is, as fractions of the screen. At most ~15 a second.
  socket.on("pos", ({ round: r, x, y, k } = {}) => {
    const p = me();
    const now = Date.now();
    if (!p || !p.share || phase !== "play" || r !== round || now - p.posAt < 60) return;
    const nx = Number(x);
    const ny = Number(y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    const f = (v) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
    p.pos = [f(nx), f(ny), k === "t" ? "t" : "a"]; // a = avatar, t = touch
    p.posAt = now;
  });
  socket.on("taunt", ({ e } = {}) => {
    const p = me();
    const now = Date.now();
    if (!p || !TAUNTS.has(e) || now - p.tauntAt < 1500) return;
    p.tauntAt = now;
    io.emit("taunt", { id: p.id, e });
  });
  socket.on("skip", () => {
    if (!isHost()) return;
    if (phase === "play") endRound();
    else if (phase === "intro") setPhase("play", ROUND_MS, endRound);
    else if (phase === "between") nextRound();
  });
  socket.on("kick", ({ id } = {}) => {
    if (!isHost() || id === hostId || !players.has(id)) return;
    players.delete(id);
    for (const s of io.sockets.sockets.values()) if (s.data.playerId === id) s.disconnect(true);
    broadcast(true);
    maybeEndEarly();
  });
  socket.on("disconnect", () => {
    const p = me();
    if (!p) return;
    const stillHere = [...io.sockets.sockets.values()].some((s) => s.id !== socket.id && s.data.playerId === p.id);
    if (stillHere) return;
    p.connected = false;
    if (hostId === p.id) {
      const next = [...players.values()].find((x) => x.connected);
      if (next) hostId = next.id;
    }
    broadcast(true);
    maybeEndEarly();
  });
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  http.listen(PORT, "0.0.0.0", () => console.log(`[game] listening on :${PORT}`));
}
export { app, http, io, postResults, playerIdFromToken };
