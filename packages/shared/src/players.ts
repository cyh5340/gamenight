import type { Outcome, Player } from "./types.js";
import { cleanText, uniqueName } from "./util.js";

export const MAX_PLAYERS = 16;
export const MAX_NAME = 20;

/** The slice of state that player management touches; every game embeds it. */
export interface Seats {
  players: Player[];
  hostId: string | null;
  /** Kicked player ids may not rejoin this room. */
  kicked: string[];
}

export function findPlayer(s: Seats, id: string): Player | undefined {
  return s.players.find((p) => p.id === id);
}

/**
 * Join, or re-join with the same id (reconnect keeps the seat and score).
 * `allowNew` is false once the game has started: late joiners can't take a seat.
 */
export function join<S extends Seats>(
  s: S,
  playerId: string,
  rawName: string,
  now: number,
  allowNew: boolean,
): Outcome<S> {
  if (s.kicked.includes(playerId)) return { state: s, error: "You were removed from this room." };
  const existing = findPlayer(s, playerId);
  if (existing) {
    const players = s.players.map((p) =>
      p.id === playerId ? { ...p, connected: true, seenAt: now } : p,
    );
    return { state: { ...s, players } };
  }
  if (!allowNew) return { state: s, error: "This game already started. Catch the next one!" };
  if (s.players.length >= MAX_PLAYERS) return { state: s, error: "This room is full." };
  const cleaned = cleanText(rawName, MAX_NAME);
  if (!cleaned) return { state: s, error: "Pick a name first." };
  const name = uniqueName(
    cleaned,
    s.players.map((p) => p.name),
  );
  const player: Player = { id: playerId, name, joinedAt: now, connected: true, seenAt: now };
  return {
    state: { ...s, players: [...s.players, player], hostId: s.hostId ?? playerId },
  };
}

export function setConnection<S extends Seats>(
  s: S,
  playerId: string,
  connected: boolean,
  now: number,
): S {
  if (!findPlayer(s, playerId)) return s;
  return {
    ...s,
    players: s.players.map((p) => (p.id === playerId ? { ...p, connected, seenAt: now } : p)),
  };
}

export function kick<S extends Seats>(s: S, byId: string, targetId: string): Outcome<S> {
  if (s.hostId !== byId) return { state: s, error: "Only the host can remove players." };
  if (byId === targetId) return { state: s, error: "You can't remove yourself." };
  if (!findPlayer(s, targetId)) return { state: s, error: "No such player." };
  const players = s.players.filter((p) => p.id !== targetId);
  return { state: { ...s, players, kicked: [...s.kicked, targetId] } };
}

/** If the host has been disconnected too long, hand off to the longest-seated connected player. */
export function handOffHost<S extends Seats>(s: S, now: number, timeoutMs: number): S {
  const host = s.hostId ? findPlayer(s, s.hostId) : undefined;
  if (host && (host.connected || now - host.seenAt < timeoutMs)) return s;
  const next = s.players.filter((p) => p.connected).sort((a, b) => a.joinedAt - b.joinedAt)[0];
  const nextId = next?.id ?? (host ? s.hostId : (s.players[0]?.id ?? null));
  return nextId === s.hostId ? s : { ...s, hostId: nextId };
}

/** Standard competition ranking ("1224"): ties share a rank. */
export function rank<T extends { score: number }>(rows: T[]): (T & { rank: number })[] {
  const sorted = rows.slice().sort((a, b) => b.score - a.score);
  let lastScore = Number.NaN;
  let lastRank = 0;
  return sorted.map((r, i) => {
    if (r.score !== lastScore) {
      lastRank = i + 1;
      lastScore = r.score;
    }
    return { ...r, rank: lastRank };
  });
}
