import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Small limits so the tests can hit them.
process.env.CHAT_BUILDS_PER_DAY = "2";
process.env.MAX_CONCURRENT_BUILDS = "3";
process.env.DAILY_BUILD_CAP = "5";
process.env.CHAT_GAMES_PER_DAY = "4";
process.env.MAX_CONCURRENT_STARTS = "6";
process.env.GAME_IDLE_MS = String(10 * 60_000);

const { useMemoryDb, db } = await import("./db");
const { freshLimitReason, startLimitReason, reapIdleGames } = await import("./games");

const NOW = 1_800_000_000_000;
let n = 0;
function game(fields: Record<string, string | number | null>) {
  const row = { id: `g${++n}`, slug: `s${n}`, group_id: "chatA", kind: "generated", status: "live", created_at: NOW, ...fields };
  db().prepare("INSERT OR IGNORE INTO groups (id, created_at) VALUES (?, ?)").run(row.group_id, NOW);
  const cols = Object.keys(row);
  db()
    .prepare(`INSERT INTO games (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
    .run(...(Object.values(row) as (string | number | null)[]));
  return row.id;
}

beforeEach(() => {
  useMemoryDb();
  for (const id of ["chatA", "chatB"]) db().prepare("INSERT INTO groups (id, created_at) VALUES (?, ?)").run(id, NOW);
});

describe("fresh-build limits (the expensive path)", () => {
  it("allows a fresh build when under every limit", () => {
    expect(freshLimitReason("chatA", NOW)).toBeNull();
  });

  it("caps fresh builds per chat per rolling day; re-themes don't count", () => {
    game({ mode: "fresh", build_started_at: NOW - 60_000, status: "finished" });
    game({ mode: "reuse", build_started_at: NOW - 60_000, status: "finished" });
    expect(freshLimitReason("chatA", NOW)).toBeNull();
    game({ mode: "fresh", build_started_at: NOW - 120_000, status: "finished" });
    expect(freshLimitReason("chatA", NOW)).toMatch(/brand-new/);
    expect(freshLimitReason("chatB", NOW)).toBeNull();
    expect(freshLimitReason("chatA", NOW + 25 * 3600_000)).toBeNull();
  });

  it("caps concurrent fresh builds across everyone", () => {
    for (let i = 0; i < 3; i++) game({ group_id: `chat${i}`, mode: "fresh", status: "building", build_started_at: NOW - 1000 });
    expect(freshLimitReason("chatB", NOW)).toMatch(/cooking right now/);
  });

  it("caps total fresh builds per day across everyone", () => {
    for (let i = 0; i < 5; i++) game({ group_id: `other${i}`, mode: "fresh", status: "finished", build_started_at: NOW - 1000 });
    expect(freshLimitReason("chatB", NOW)).toMatch(/capacity/);
  });
});

describe("start limits (any game)", () => {
  it("caps games per chat per day, counting re-themes too", () => {
    for (let i = 0; i < 4; i++) game({ mode: "reuse", status: "finished", build_started_at: NOW - 1000 });
    expect(startLimitReason("chatA", NOW)).toMatch(/daily max/);
    expect(startLimitReason("chatB", NOW)).toBeNull();
  });

  it("caps games being set up at once", () => {
    for (let i = 0; i < 6; i++) game({ group_id: `c${i}`, mode: "reuse", status: "building", build_started_at: NOW - 1000 });
    expect(startLimitReason("chatB", NOW)).toMatch(/cooking right now/);
  });
});

describe("idle shutdown", () => {
  let server: Server;
  let connected = 0;
  let url = "";
  beforeAll(async () => {
    server = createServer((_req, res) => res.end(JSON.stringify({ ok: true, connected })));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  const status = (id: string) => (db().prepare("SELECT status, error, last_active_at FROM games WHERE id = ?").get(id) as { status: string; error: string | null; last_active_at: number });

  it("keeps a game with players and refreshes its activity time", async () => {
    connected = 2;
    const id = game({ room_url: url, ready_at: NOW - 60 * 60_000, last_active_at: NOW - 60 * 60_000 });
    await reapIdleGames(NOW);
    expect(status(id)).toMatchObject({ status: "live", last_active_at: NOW });
  });

  it("gives an empty game the idle window, then shuts it down", async () => {
    connected = 0;
    const fresh = game({ room_url: url, ready_at: NOW - 5 * 60_000, last_active_at: NOW - 5 * 60_000 });
    const stale = game({ room_url: url, ready_at: NOW - 30 * 60_000, last_active_at: NOW - 11 * 60_000 });
    await reapIdleGames(NOW);
    expect(status(fresh).status).toBe("live");
    expect(status(stale)).toMatchObject({ status: "expired", error: "idle" });
  });

  it("treats an unreachable game as empty", async () => {
    const id = game({ room_url: "http://127.0.0.1:1", ready_at: NOW - 20 * 60_000, last_active_at: NOW - 20 * 60_000 });
    await reapIdleGames(NOW);
    expect(status(id).status).toBe("expired");
  });
});
