import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Small limits so the tests can hit them.
process.env.CHAT_BUILDS_PER_DAY = "2";
process.env.MAX_CONCURRENT_BUILDS = "3";
process.env.DAILY_BUILD_CAP = "5";
process.env.GAME_IDLE_MS = String(10 * 60_000);

const { useMemoryDb, db } = await import("./db");
const { buildLimitReason, reapIdleGames } = await import("./games");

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

describe("build limits", () => {
  it("allows a build when under every limit", () => {
    expect(buildLimitReason("chatA", NOW)).toBeNull();
  });

  it("caps builds per chat per rolling day, without affecting other chats", () => {
    game({ build_started_at: NOW - 60_000, status: "finished" });
    game({ build_started_at: NOW - 120_000, status: "finished" });
    expect(buildLimitReason("chatA", NOW)).toMatch(/daily max/);
    expect(buildLimitReason("chatB", NOW)).toBeNull();
    // Older than 24h no longer counts.
    expect(buildLimitReason("chatA", NOW + 25 * 3600_000)).toBeNull();
  });

  it("caps concurrent builds across everyone", () => {
    for (let i = 0; i < 3; i++) game({ group_id: `chat${i}`, status: "building", build_started_at: NOW - 1000 });
    expect(buildLimitReason("chatB", NOW)).toMatch(/cooking right now/);
  });

  it("caps total builds per day across everyone", () => {
    for (let i = 0; i < 5; i++) game({ group_id: `other${i}`, status: "finished", build_started_at: NOW - 1000 });
    expect(buildLimitReason("chatB", NOW)).toMatch(/capacity/);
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
