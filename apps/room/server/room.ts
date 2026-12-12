// One live game. Owns the authoritative state and decides who sees what.
// Transport-agnostic: index.ts wires it to Socket.IO, tests drive it directly.

import { createHash } from "node:crypto";
import {
  getGame,
  type CreateOptions,
  type GameDefinition,
  type GameKind,
  type GameSummary,
} from "@gamenight/shared";

export function playerIdFromToken(token: string): string {
  return createHash("sha256").update(`gamenight:${token}`).digest("base64url").slice(0, 16);
}

export interface RoomEvents {
  /** State changed; push fresh views to everyone. */
  onChange(): void;
  /** Game just finished (fires once). */
  onFinished(summary: GameSummary): void;
}

export class Room {
  readonly kind: GameKind;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly game: GameDefinition<any, any, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private state: any;
  private finished = false;
  /** playerId -> number of open connections (a phone can have two tabs). */
  private readonly connections = new Map<string, number>();

  constructor(
    kind: GameKind,
    opts: CreateOptions,
    private readonly events: RoomEvents,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    restored?: any,
  ) {
    this.kind = kind;
    this.game = getGame(kind);
    this.state = restored ?? this.game.create(opts);
    this.finished = this.game.isOver(this.state);
  }

  snapshot(): unknown {
    return this.state;
  }

  isSeated(playerId: string): boolean {
    return this.state.players.some((p: { id: string }) => p.id === playerId);
  }

  isKicked(playerId: string): boolean {
    return this.state.kicked.includes(playerId);
  }

  view(playerId: string | null): unknown {
    return this.game.view(this.state, playerId);
  }

  /** Socket attached. Joins (or rejoins) the player. */
  connect(playerId: string, name: string | undefined, now: number): { ok: boolean; error?: string } {
    const seated = this.isSeated(playerId);
    if (!seated && !name) return { ok: false, error: "needs-name" };
    const out = this.game.reduce(this.state, { type: "join", playerId, name: name ?? "" }, now);
    if (out.error) return { ok: false, error: out.error };
    this.connections.set(playerId, (this.connections.get(playerId) ?? 0) + 1);
    this.commit(out.state, now);
    return { ok: true };
  }

  /** Socket detached. Only marks the player offline when their last connection closes. */
  disconnect(playerId: string, now: number): void {
    const n = (this.connections.get(playerId) ?? 0) - 1;
    if (n > 0) {
      this.connections.set(playerId, n);
      return;
    }
    this.connections.delete(playerId);
    if (!this.isSeated(playerId)) return;
    const out = this.game.reduce(this.state, { type: "connection", playerId, connected: false }, now);
    this.commit(out.state, now);
  }

  act(playerId: string, action: { type: string } & Record<string, unknown>, now: number) {
    if (action.type === "join" || action.type === "connection") {
      return { ok: false, error: "Not allowed." };
    }
    const out = this.game.reduce(this.state, { ...action, playerId }, now);
    if (out.error) return { ok: false, error: out.error };
    this.commit(out.state, now);
    return { ok: true };
  }

  tick(now: number): void {
    const next = this.game.tick(this.state, now);
    if (next !== this.state) this.commit(next, now);
  }

  summary(): GameSummary {
    return this.game.summarize(this.state);
  }

  private commit(next: unknown, _now: number): void {
    if (next === this.state) return;
    this.state = next;
    this.events.onChange();
    if (!this.finished && this.game.isOver(this.state)) {
      this.finished = true;
      this.events.onFinished(this.game.summarize(this.state));
    }
  }
}
