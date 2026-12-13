// Draw-and-guess: players take turns drawing a secret word live; everyone else watches the
// strokes appear and taps one of four answers. Faster correct guesses score more; the drawer
// scores for each correct guess. All wording/colors/words come from game.config.json.
// Same plumbing as every Game Night game (healthz, join key, player tokens, postResults).

import { createHash } from "node:crypto";
import { writeFileSync, readFileSync } from "node:fs";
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
const FAST = process.env.GAME_FAST === "1";

export const CONFIG = JSON.parse(readFileSync(join(here, "game.config.json"), "utf8"));
const num = (v, lo, hi, dflt) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : dflt);
const T = CONFIG.tuning ?? {};
const ROUNDS = num(T.rounds, 1, 3, 1);
const DRAW_MS = FAST ? 1500 : num(T.drawSeconds, 20, 120, 60) * 1000;
const REVEAL_MS = FAST ? 200 : num(T.revealSeconds, 2, 15, 5) * 1000;
const MAX_GUESS = num(T.maxGuessPoints, 10, 500, 100);
const DRAWER_PER = num(T.drawerPointsPerGuess, 0, 300, 40);
const MAX_TURNS = 12;
const MAX_POINTS = 6000; // per drawing: plenty for a sketch, small on the wire
const FALLBACK_WORDS = ["cat", "pizza", "rocket", "snowman", "guitar", "cactus", "dragon", "umbrella"];
const WORDS = (() => {
  const list = Array.isArray(CONFIG.words) ? [...new Set(CONFIG.words.map((w) => String(w).trim().slice(0, 40)).filter(Boolean))] : [];
  return list.length >= 4 ? list : FALLBACK_WORDS;
})();

const app = express();
const http = createServer(app);
// Strokes are small batches (one finished stroke per message), so a modest buffer is enough.
const io = new Server(http, { transports: ["polling", "websocket"], pingInterval: 10_000, pingTimeout: 8_000, maxHttpBufferSize: 64_000 });

app.get("/healthz", (_req, res) => res.json({ ok: true, connected: io.engine.clientsCount }));
app.get("/config.json", (_req, res) => res.json(CONFIG));
app.use(express.static(join(here, "public"), { index: "index.html" }));

io.use((socket, next) => {
  if (ROOM_KEY && socket.handshake.auth?.k !== ROOM_KEY) return next(new Error("bad-room-key"));
  next();
});

const playerIdFromToken = (token) => createHash("sha256").update(`gamenight:${token}`).digest("base64url").slice(0, 16);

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
      if (res.ok || [401, 404, 409].includes(res.status)) return;
    } catch (e) {
      console.warn(`[game] results POST failed (attempt ${attempt})`, e.message);
    }
    await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** attempt)));
  }
}

// ---- state ---------------------------------------------------------------------------------

const players = new Map(); // id -> { id, name, connected, score, correct, fastestMs, drew }
let hostId = null;
let phase = "lobby"; // lobby | draw | reveal | over
let order = []; // drawer ids, one entry per turn
let turn = 0;
let drawerId = null;
let word = null;
let options = [];
let strokes = []; // [{ c, w, p: [x,y,x,y...] }] in 0..1000 board units
let pointCount = 0;
let guesses = new Map(); // id -> { choice, ms, correct }
let phaseEndsAt = 0;
let phaseTimer = null;
let turnStartedAt = 0;
let startedAt = null;
let final = null;
let lastReveal = null;
const usedWords = new Set();

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

function publicPlayers() {
  return [...players.values()].map((p) => ({ id: p.id, name: p.name, connected: p.connected, score: p.score, guessed: guesses.has(p.id) }));
}

function broadcast() {
  const msLeft = Math.max(0, phaseEndsAt - Date.now());
  for (const s of io.sockets.sockets.values()) {
    const you = s.data.playerId ?? null;
    const drawing = phase === "draw";
    s.emit("state", {
      you, hostId, players: publicPlayers(), phase, turn: turn + 1, turns: order.length, drawerId, msLeft,
      // The secret goes only to the drawer until the reveal.
      word: phase === "reveal" || (drawing && you === drawerId) ? word : null,
      options: drawing && you !== drawerId ? options : [],
      myGuess: guesses.get(you)?.choice ?? null,
      lastReveal, final, resultsUrl: RESULTS_URL,
    });
  }
}

function setPhase(next, ms, then) {
  clearTimeout(phaseTimer);
  phase = next;
  phaseEndsAt = ms ? Date.now() + ms : 0;
  if (ms && then) phaseTimer = setTimeout(then, ms);
  broadcast();
}

function startGame() {
  const ids = [...players.values()].filter((p) => p.connected).map((p) => p.id);
  if (ids.length < 2) return;
  for (const p of players.values()) Object.assign(p, { score: 0, correct: 0, fastestMs: null, drew: 0 });
  order = [];
  for (let r = 0; r < ROUNDS; r++) order.push(...shuffle([...ids]));
  order = order.slice(0, MAX_TURNS);
  turn = -1;
  startedAt = Date.now();
  final = null;
  nextTurn();
}

function nextTurn() {
  turn += 1;
  // Skip drawers who left.
  while (turn < order.length && !players.get(order[turn])?.connected) turn += 1;
  if (turn >= order.length) return endGame();
  drawerId = order[turn];
  const fresh = WORDS.filter((w) => !usedWords.has(w));
  word = shuffle(fresh.length ? fresh : [...WORDS])[0];
  usedWords.add(word);
  options = shuffle([word, ...shuffle(WORDS.filter((w) => w !== word)).slice(0, 3)]);
  strokes = [];
  pointCount = 0;
  guesses = new Map();
  lastReveal = null;
  turnStartedAt = Date.now();
  io.emit("strokes:reset");
  setPhase("draw", DRAW_MS, reveal);
}

function reveal() {
  if (phase !== "draw") return;
  const drawer = players.get(drawerId);
  const right = [...guesses.entries()].filter(([, g]) => g.correct).sort((a, b) => a[1].ms - b[1].ms);
  if (drawer) {
    drawer.drew += 1;
    drawer.score += right.length * DRAWER_PER;
  }
  lastReveal = {
    word,
    drawerId,
    results: [...guesses.entries()].map(([id, g]) => ({ id, name: players.get(id)?.name ?? "?", correct: g.correct, ms: g.ms })),
  };
  setPhase("reveal", REVEAL_MS, nextTurn);
}

function endGame() {
  const list = [...players.values()].filter((p) => order.includes(p.id)).sort((a, b) => b.score - a.score);
  let rank = 0;
  let prev = null;
  const standings = list.map((p, i) => {
    if (p.score !== prev) rank = i + 1;
    prev = p.score;
    return { playerId: p.id, name: p.name, score: p.score, rank };
  });
  const A = CONFIG.copy?.awards ?? {};
  const awards = [];
  if (standings[0]) awards.push({ key: "winner", label: A.winner ?? "Winner", name: standings[0].name, detail: `${standings[0].score}` });
  const artist = [...list].sort((a, b) => b.correct - a.correct)[0];
  const fastest = list.filter((p) => p.fastestMs !== null).sort((a, b) => a.fastestMs - b.fastestMs)[0];
  if (artist?.correct > 0) awards.push({ key: "artist", label: A.artist ?? "Best artist", name: artist.name, detail: `${artist.correct}` });
  if (fastest) awards.push({ key: "fastest", label: A.fastest ?? "Fastest finger", name: fastest.name, detail: `${(fastest.fastestMs / 1000).toFixed(1)}s` });
  final = { standings, awards };
  drawerId = null;
  setPhase("over", 0);
  void postResults({ kind: "generated", title: CONFIG.title, theme: CONFIG.tagline ?? null, playerCount: standings.length, roundsPlayed: turn, standings, awards, bestLine: null, startedAt, endedAt: Date.now() });
}

io.on("connection", (socket) => {
  socket.on("hello", ({ token, name } = {}, ack = () => {}) => {
    if (typeof token !== "string" || token.length < 16 || token.length > 200) return ack({ ok: false, error: "Bad token" });
    const id = playerIdFromToken(token);
    let p = players.get(id);
    if (!p) {
      const clean = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 20);
      if (!clean) return ack({ ok: false, error: "needs-name" });
      if (players.size >= 16) return ack({ ok: false, error: "full" });
      p = { id, name: clean, connected: true, score: 0, correct: 0, fastestMs: null, drew: 0 };
      players.set(id, p);
    }
    p.connected = true;
    hostId ??= id;
    socket.data.playerId = id;
    ack({ ok: true, playerId: id });
    socket.emit("strokes:all", strokes);
    broadcast();
  });

  const isHost = () => socket.data.playerId && socket.data.playerId === hostId;

  socket.on("start", () => {
    if (isHost() && (phase === "lobby" || phase === "over")) startGame();
  });
  socket.on("stroke", (s) => {
    if (phase !== "draw" || socket.data.playerId !== drawerId || !s || !Array.isArray(s.p)) return;
    const p = s.p.slice(0, 2000).map((v) => Math.max(0, Math.min(1000, Math.round(Number(v) || 0))));
    if (p.length < 2 || pointCount + p.length / 2 > MAX_POINTS) return;
    pointCount += p.length / 2;
    const stroke = { c: Math.max(0, Math.min(4, Number(s.c) | 0)), w: Math.max(2, Math.min(40, Number(s.w) | 0)), p };
    strokes.push(stroke);
    socket.broadcast.emit("stroke", stroke);
  });
  socket.on("clear", () => {
    if (phase !== "draw" || socket.data.playerId !== drawerId) return;
    strokes = [];
    pointCount = 0;
    io.emit("strokes:reset");
  });
  socket.on("guess", ({ choice } = {}) => {
    const id = socket.data.playerId;
    if (phase !== "draw" || !id || id === drawerId || guesses.has(id) || !options.includes(choice)) return;
    const ms = Date.now() - turnStartedAt;
    const correct = choice === word;
    guesses.set(id, { choice, ms, correct });
    const p = players.get(id);
    if (correct && p) {
      p.score += Math.round(MAX_GUESS * Math.max(0.3, 1 - ms / DRAW_MS));
      p.fastestMs = p.fastestMs === null ? ms : Math.min(p.fastestMs, ms);
      const d = players.get(drawerId);
      if (d) d.correct += 1;
    }
    broadcast();
    const guessers = [...players.values()].filter((x) => x.connected && x.id !== drawerId);
    if (guessers.every((x) => guesses.has(x.id))) reveal();
  });
  socket.on("skip", () => {
    if (!isHost()) return;
    if (phase === "draw") reveal();
    else if (phase === "reveal") nextTurn();
  });
  socket.on("kick", ({ id } = {}) => {
    if (!isHost() || id === hostId || !players.has(id)) return;
    players.delete(id);
    for (const s of io.sockets.sockets.values()) if (s.data.playerId === id) s.disconnect(true);
    if (id === drawerId && phase === "draw") reveal();
    else broadcast();
  });
  socket.on("disconnect", () => {
    const p = players.get(socket.data.playerId);
    if (!p) return;
    if ([...io.sockets.sockets.values()].some((s) => s.id !== socket.id && s.data.playerId === p.id)) return;
    p.connected = false;
    if (hostId === p.id) hostId = [...players.values()].find((x) => x.connected)?.id ?? hostId;
    broadcast();
  });
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  http.listen(PORT, "0.0.0.0", () => console.log(`[game] listening on :${PORT}`));
}
export { app, http, io };
