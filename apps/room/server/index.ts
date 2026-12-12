// Room server: game server + player web client on one origin/port.
// Runs as a local process (LocalRoomProvider) or inside a Luxor sandbox (LuxorRoomProvider).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server, type Socket } from "socket.io";
import type {
  ClientToServer,
  GameKind,
  GameSummary,
  ResultsPost,
  ServerToClient,
  StatePayload,
} from "@gamenight/shared";
import { RateLimiter } from "./ratelimit.js";
import { playerIdFromToken, Room } from "./room.js";

const env = process.env;
const PORT = Number(env.PORT ?? 8080);
const ROOM_ID = env.ROOM_ID ?? "local";
const ROOM_KEY = env.ROOM_KEY ?? ""; // join key from the /g/:slug redirect; empty = open (dev only)
const KIND = (env.GAME_KIND ?? "who-said-it") as GameKind;
const HOME_URL = env.HOME_URL?.replace(/\/$/, "") ?? "";
const ROOM_SECRET = env.ROOM_SECRET ?? "";
const RESULTS_URL = env.RESULTS_URL ?? null;
// Never /tmp: Luxor clears it on snapshot. Home dir survives pause/resume.
// A bare `pnpm dev` (no ROOM_ID) doesn't persist, so every run starts a fresh game.
const STATE_FILE = env.STATE_FILE ?? (env.ROOM_ID ? join(homedir(), "gamenight-room", `${ROOM_ID}.json`) : null);
const isProd = env.NODE_ENV === "production";
const here = dirname(fileURLToPath(import.meta.url));

// ---- state persistence (survives a process restart inside the sandbox) -----------

interface Persisted {
  state: unknown;
  resultsPosted: boolean;
}

function load(): Persisted | null {
  if (!STATE_FILE) return null;
  try {
    if (!existsSync(STATE_FILE)) return null;
    return JSON.parse(readFileSync(STATE_FILE, "utf8")) as Persisted;
  } catch (e) {
    console.warn("[room] could not read state file, starting fresh", e);
    return null;
  }
}

let resultsPosted = false;
let saveTimer: NodeJS.Timeout | null = null;
function scheduleSave(): void {
  if (saveTimer || !STATE_FILE) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      if (!STATE_FILE) return;
      mkdirSync(dirname(STATE_FILE), { recursive: true });
      const tmp = `${STATE_FILE}.tmp`;
      writeFileSync(tmp, JSON.stringify({ state: room.snapshot(), resultsPosted } satisfies Persisted));
      renameSync(tmp, STATE_FILE);
    } catch (e) {
      console.warn("[room] save failed", e);
    }
  }, 250);
}

// ---- results callback --------------------------------------------------------------

async function postResults(summary: GameSummary): Promise<void> {
  if (!HOME_URL || !ROOM_SECRET) {
    console.log("[room] game over (no HOME_URL configured):", JSON.stringify(summary));
    return;
  }
  const body: ResultsPost = { roomId: ROOM_ID, summary };
  for (let attempt = 1; attempt <= 12 && !resultsPosted; attempt++) {
    try {
      const res = await fetch(`${HOME_URL}/api/rooms/${encodeURIComponent(ROOM_ID)}/results`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ROOM_SECRET}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok || res.status === 409) {
        resultsPosted = true;
        scheduleSave();
        console.log("[room] results delivered");
        return;
      }
      console.warn(`[room] results POST got ${res.status}`);
      if (res.status === 401 || res.status === 404) return; // retrying won't help
    } catch (e) {
      console.warn(`[room] results POST failed (attempt ${attempt})`, (e as Error).message);
    }
    await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** attempt)));
  }
}

// ---- room + transport ------------------------------------------------------------------

const persisted = load();
resultsPosted = persisted?.resultsPosted ?? false;

const room = new Room(
  KIND,
  {
    seed: Number(env.ROOM_SEED ?? Date.now()) | 0,
    now: Date.now(),
    theme: env.THEME ?? null,
    // e.g. TIMING='{"revealMs":1000}' to speed up local testing
    settings: env.TIMING ? JSON.parse(env.TIMING) : undefined,
  },
  {
    onChange: () => {
      broadcast();
      scheduleSave();
    },
    onFinished: (summary) => void postResults(summary),
  },
  persisted?.state,
);
if (room.summary().endedAt && !resultsPosted) void postResults(room.summary());

const app = express();
const http = createServer(app);
const io = new Server<ClientToServer, ServerToClient>(http, {
  // Long-polling first, then upgrade: works even if a proxy limits WebSockets.
  transports: ["polling", "websocket"],
  pingInterval: 10_000,
  pingTimeout: 8_000,
  maxHttpBufferSize: 16_000,
});

const helloLimiter = new RateLimiter(20, 60_000); // per IP
const seatLimiter = new RateLimiter(30, 60_000); // new seats per room

function clientIp(socket: Socket): string {
  const fwd = socket.handshake.headers["x-forwarded-for"];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0]?.trim();
  return first || socket.handshake.address;
}

function payload(playerId: string | null): StatePayload {
  return { kind: KIND, view: room.view(playerId), serverNow: Date.now(), resultsUrl: RESULTS_URL };
}

function broadcast(): void {
  for (const socket of io.sockets.sockets.values()) {
    socket.emit("state", payload((socket.data.playerId as string | undefined) ?? null));
  }
}

io.use((socket, next) => {
  if (ROOM_KEY && socket.handshake.auth?.k !== ROOM_KEY) return next(new Error("bad-room-key"));
  next();
});

io.on("connection", (socket) => {
  socket.on("hello", (msg, ack) => {
    if (typeof ack !== "function") return;
    const now = Date.now();
    if (!helloLimiter.allow(clientIp(socket), now)) return ack({ ok: false, error: "Slow down a sec." });
    const token = typeof msg?.token === "string" ? msg.token : "";
    if (token.length < 16 || token.length > 128) return ack({ ok: false, error: "Bad token." });
    const playerId = playerIdFromToken(token);
    if (room.isKicked(playerId)) {
      socket.emit("kicked", { message: "The host removed you from this game." });
      return ack({ ok: false, error: "removed" });
    }
    const isNew = !room.isSeated(playerId);
    if (isNew && msg.name && !seatLimiter.allow("seats", now)) {
      return ack({ ok: false, error: "Too many people joining at once. Try again in a moment." });
    }
    if (socket.data.playerId) room.disconnect(socket.data.playerId as string, now);
    const res = room.connect(playerId, msg.name, now);
    if (!res.ok) {
      socket.data.playerId = undefined;
      socket.emit("state", payload(null)); // spectators can still see the lobby
      return ack(res);
    }
    socket.data.playerId = playerId;
    ack({ ok: true, playerId });
    socket.emit("state", payload(playerId));
  });

  socket.on("action", (action, ack) => {
    if (typeof ack !== "function") return;
    const playerId = socket.data.playerId as string | undefined;
    if (!playerId) return ack({ ok: false, error: "Join first." });
    if (!action || typeof action.type !== "string") return ack({ ok: false, error: "Bad action." });
    const res = room.act(playerId, action, Date.now());
    ack(res);
    if (res.ok && action.type === "kick" && typeof action.targetId === "string") {
      for (const s of io.sockets.sockets.values()) {
        if (s.data.playerId === action.targetId) {
          s.emit("kicked", { message: "The host removed you from this game." });
          s.data.playerId = undefined;
          s.disconnect(true);
        }
      }
    }
  });

  socket.on("disconnect", () => {
    const playerId = socket.data.playerId as string | undefined;
    if (playerId) room.disconnect(playerId, Date.now());
  });
});

setInterval(() => room.tick(Date.now()), 250).unref();

app.get("/healthz", (_req, res) => {
  res.json({ ok: true, roomId: ROOM_ID, kind: KIND, over: !!room.summary().endedAt, resultsPosted });
});

if (isProd) {
  const dist = resolve(here, "../dist/client");
  app.use(express.static(dist, { index: false, maxAge: "1h" }));
  app.get("/{*path}", (_req, res) => res.sendFile(join(dist, "index.html")));
} else {
  const { createServer: createVite } = await import("vite");
  const vite = await createVite({
    configFile: resolve(here, "../vite.config.ts"),
    server: { middlewareMode: true, hmr: { server: http } },
    appType: "spa",
  });
  app.use(vite.middlewares);
}

http.listen(PORT, env.HOST ?? "0.0.0.0", () => {
  console.log(`[room] ${KIND} room ${ROOM_ID} listening on :${PORT}${isProd ? "" : " (dev)"}`);
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    io.close();
    process.exit(0);
  });
}
