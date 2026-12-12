import { describe, expect, it, vi } from "vitest";
import { RateLimiter } from "./ratelimit.js";
import { playerIdFromToken, Room } from "./room.js";

const T = 5_000_000;

describe("Room", () => {
  it("derives a stable public id from the private token", () => {
    expect(playerIdFromToken("secret-token-123456")).toBe(playerIdFromToken("secret-token-123456"));
    expect(playerIdFromToken("secret-token-123456")).not.toContain("secret");
  });

  it("reconnect keeps the seat; last connection closing marks the player offline", () => {
    const onChange = vi.fn();
    const room = new Room("who-said-it", { seed: 1, now: T }, { onChange, onFinished: vi.fn() });
    expect(room.connect("p1", undefined, T)).toEqual({ ok: false, error: "needs-name" });
    expect(room.connect("p1", "Pat", T).ok).toBe(true);
    expect(room.connect("p1", undefined, T).ok).toBe(true); // second tab
    room.disconnect("p1", T);
    const players = () => (room.view("p1") as { players: { connected: boolean }[] }).players;
    expect(players()[0]!.connected).toBe(true);
    room.disconnect("p1", T);
    expect(players()[0]!.connected).toBe(false);
    expect(room.connect("p1", undefined, T).ok).toBe(true);
    expect(players()[0]!.connected).toBe(true);
    expect(onChange).toHaveBeenCalled();
  });

  it("refuses spoofed join/connection actions", () => {
    const room = new Room("who-said-it", { seed: 1, now: T }, { onChange: vi.fn(), onFinished: vi.fn() });
    room.connect("p1", "Pat", T);
    expect(room.act("p1", { type: "connection", connected: false }, T).ok).toBe(false);
  });
});

describe("RateLimiter", () => {
  it("allows up to the limit per window", () => {
    const rl = new RateLimiter(2, 1000);
    expect([rl.allow("ip", 0), rl.allow("ip", 1), rl.allow("ip", 2)]).toEqual([true, true, false]);
    expect(rl.allow("ip", 1000)).toBe(true);
  });
});
