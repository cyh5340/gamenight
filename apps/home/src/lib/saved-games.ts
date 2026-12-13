// A chat's saved games: every game the chat made, listed by /games and replayable by number.
// How many a chat can keep depends on its plan (config.plans), or a per-chat override.
// When full, the least recently played game makes room for the new one.

import { config, newSecret } from "./config";
import { db, type GroupRow, type SavedGameRow } from "./db";

export function savedGamesLimit(g: Pick<GroupRow, "plan" | "saved_games_limit">): number {
  if (g.saved_games_limit !== null && g.saved_games_limit !== undefined) return Math.max(0, g.saved_games_limit);
  return config.plans[g.plan] ?? config.plans.free ?? 5;
}

/** Newest first: the order /games shows and numbers them in. */
export function listSavedGames(chatId: string): SavedGameRow[] {
  return db().prepare("SELECT * FROM saved_games WHERE group_id = ? ORDER BY last_played_at DESC, created_at DESC").all(chatId) as unknown as SavedGameRow[];
}

export interface SaveInput {
  chatId: string;
  sourceGameId: string;
  title: string;
  tagline: string | null;
  templateId: string | null;
  configJson: string;
  artQueries: unknown[] | null;
}

/**
 * Saves a game to the chat's list. Returns its id (null if the chat's limit is 0) and the
 * games removed to make room.
 */
export function saveGame(input: SaveInput, now = Date.now()): { id: string | null; evicted: SavedGameRow[] } {
  const group = db().prepare("SELECT plan, saved_games_limit FROM groups WHERE id = ?").get(input.chatId) as Pick<GroupRow, "plan" | "saved_games_limit">;
  const limit = savedGamesLimit(group);
  if (limit === 0) return { id: null, evicted: [] };
  const existing = listSavedGames(input.chatId);
  // Least recently played go first (the list is newest first).
  const evicted = existing.slice(Math.max(0, limit - 1));
  const id = `s_${newSecret(6)}`;
  const del = db().prepare("DELETE FROM saved_games WHERE id = ?");
  for (const e of evicted) del.run(e.id);
  db()
    .prepare(
      `INSERT INTO saved_games (id, group_id, source_game_id, title, tagline, template_id, config_json, art_queries, created_at, last_played_at, plays)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    )
    .run(id, input.chatId, input.sourceGameId, input.title, input.tagline, input.templateId, input.configJson, input.artQueries ? JSON.stringify(input.artQueries) : null, now, now);
  return { id, evicted };
}

export function markReplayed(id: string, now = Date.now()): void {
  db().prepare("UPDATE saved_games SET plays = plays + 1, last_played_at = ? WHERE id = ?").run(now, id);
}

/** 1-based, in /games order. */
export function savedGameByNumber(chatId: string, n: number): SavedGameRow | undefined {
  return Number.isInteger(n) && n >= 1 ? listSavedGames(chatId)[n - 1] : undefined;
}

export function forgetSavedGame(chatId: string, n: number): SavedGameRow | undefined {
  const game = savedGameByNumber(chatId, n);
  if (game) db().prepare("DELETE FROM saved_games WHERE id = ?").run(game.id);
  return game;
}

function ago(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return min <= 1 ? "just now" : `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/** The /games reply. Also opens a short window where a bare number picks a game. */
export function savedGamesText(chatId: string, now = Date.now()): string {
  const group = db().prepare("SELECT plan, saved_games_limit FROM groups WHERE id = ?").get(chatId) as Pick<GroupRow, "plan" | "saved_games_limit">;
  const limit = savedGamesLimit(group);
  const games = listSavedGames(chatId);
  if (games.length === 0) {
    return limit === 0
      ? "This chat's plan doesn't keep games. /play makes a new one any time!"
      : `No saved games yet. /play makes one, and it'll show up here (this chat keeps up to ${limit}).`;
  }
  db().prepare("UPDATE groups SET games_menu_at = ? WHERE id = ?").run(now, chatId);
  const lines = games.map((g, i) => `${i + 1}. ${g.title} · ${g.plays === 1 ? "played once" : `played ${g.plays}×`}, ${ago(now - g.last_played_at)}`);
  return [
    `🎮 This chat's games (${games.length} of ${limit} saved):`,
    ...lines,
    "",
    "Reply with a number to play it again, /play <idea> for a new one, or /forget <number> to remove one.",
  ].join("\n");
}

/** A bare number counts as a pick only shortly after /games was shown. */
export const MENU_WINDOW_MS = 15 * 60_000;
