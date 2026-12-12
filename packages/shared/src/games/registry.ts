import type { GameDefinition, GameKind } from "../types.js";
import { whoSaidIt } from "./whoSaidIt.js";

// Games are looked up by kind at runtime (room server, home server).
// Typed loosely here; each game keeps its own precise types internally.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const GAMES: Partial<Record<GameKind, GameDefinition<any, any, any>>> = {
  "who-said-it": whoSaidIt,
};

export function getGame(kind: GameKind) {
  const game = GAMES[kind];
  if (!game) throw new Error(`Unknown game: ${kind}`);
  return game;
}
