// Socket.IO contract between the room server and the player client.
// Identity: the client keeps a random secret `token` in localStorage. The server derives
// a public playerId from it, so the token is never sent to other players.

import type { GameKind } from "./types.js";

export interface HelloPayload {
  token: string;
  /** Only needed on first join; reconnects reuse the existing seat. */
  name?: string;
}

export interface Ack {
  ok: boolean;
  error?: string;
}

export interface StatePayload<V = unknown> {
  kind: GameKind;
  view: V;
  /** Server clock at send time, so clients can correct countdowns for skew. */
  serverNow: number;
  /** Where to send players when the game ends (stable home link). */
  resultsUrl: string | null;
}

export interface ServerToClient {
  state: (payload: StatePayload) => void;
  kicked: (payload: { message: string }) => void;
}

export interface ClientToServer {
  hello: (payload: HelloPayload, ack: (res: Ack & { playerId?: string }) => void) => void;
  /** `action` is a game action without `playerId`; the server fills it in from the token. */
  action: (action: Record<string, unknown> & { type: string }, ack: (res: Ack) => void) => void;
}

/** Room -> home results callback body (POST /api/rooms/:roomId/results). */
export interface ResultsPost {
  roomId: string;
  summary: import("./types.js").GameSummary;
}
