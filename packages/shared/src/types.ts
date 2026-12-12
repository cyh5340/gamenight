export type GameKind = "who-said-it" | "most-likely-to" | "generated";

export const GAME_TITLES: Record<GameKind, string> = {
  "who-said-it": "Who Said It?",
  "most-likely-to": "Most Likely To",
  generated: "Game Night",
};

export interface Player {
  id: string;
  name: string;
  joinedAt: number;
  connected: boolean;
  /** Last time the player connected or disconnected; used for host hand-off. */
  seenAt: number;
}

/** Every reducer returns a new state, or the same state plus an error string. */
export interface Outcome<S> {
  state: S;
  error?: string;
}

/** Actions every game understands. Games extend this union with their own. */
export type CommonAction =
  | { type: "join"; playerId: string; name: string }
  | { type: "connection"; playerId: string; connected: boolean }
  | { type: "kick"; playerId: string; targetId: string }
  | { type: "start"; playerId: string }
  | { type: "skip"; playerId: string };

/** What gets posted back to the home server and summarized in the group chat. */
export interface GameSummary {
  kind: GameKind;
  title: string;
  theme: string | null;
  playerCount: number;
  roundsPlayed: number;
  /** Sorted best-first. Ties share a rank. */
  standings: { playerId: string; name: string; score: number; rank: number }[];
  awards: { key: string; label: string; name: string; detail?: string }[];
  bestLine: { text: string; author: string; votes: number } | null;
  startedAt: number | null;
  endedAt: number | null;
}

export interface GameDefinition<S, A, V> {
  kind: GameKind;
  create(opts: CreateOptions): S;
  reduce(state: S, action: A, now: number): Outcome<S>;
  /** Advance timers. Must return the same object when nothing changed. */
  tick(state: S, now: number): S;
  /** Per-player view: never leaks hidden information (authors, votes in progress). */
  view(state: S, playerId: string | null): V;
  isOver(state: S): boolean;
  summarize(state: S): GameSummary;
}

export interface CreateOptions {
  seed: number;
  now: number;
  theme?: string | null;
  /** Optional custom prompts (Most Likely To); falls back to the static bank. */
  prompts?: string[];
  settings?: Partial<TimingSettings>;
}

export interface TimingSettings {
  /** How long players have to vote on a round. */
  voteMs: number;
  /** How long the reveal screen stays up before the next round. */
  revealMs: number;
  /** Final "funniest line" / awards vote. */
  finalVoteMs: number;
  /** Hand host to someone else after the host has been gone this long. */
  hostTimeoutMs: number;
}

export const DEFAULT_TIMING: TimingSettings = {
  voteMs: 30_000,
  revealMs: 9_000,
  finalVoteMs: 30_000,
  hostTimeoutMs: 45_000,
};
