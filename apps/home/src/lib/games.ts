// Game lifecycle for a group: start now, schedule + RSVP, launch, results, expiry, leaderboard.

import { createHash, timingSafeEqual } from "node:crypto";
import { formatResults, GAME_TITLES, type GameKind, type GameSummary } from "@gamenight/shared";
import { config, newSecret } from "./config";
import { db, memberHash, tx, utcDay, type GameRow, type GroupRow } from "./db";
import { sendText, sendTextAndLink } from "./messenger";
import { roomProvider } from "./rooms/provider";
import { formatWhen } from "./when";

const LIVE_STATUSES = ["starting", "live"];

export function gameLink(slug: string): string {
  return `${config.publicUrl}/g/${slug}`;
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

// ---- groups & activity -------------------------------------------------------------

export function ensureGroup(chatId: string, opts: { isFake?: boolean } = {}): GroupRow {
  db()
    .prepare("INSERT OR IGNORE INTO groups (id, created_at, is_fake) VALUES (?, ?, ?)")
    .run(chatId, Date.now(), opts.isFake ? 1 : 0);
  return getGroup(chatId)!;
}

export function getGroup(chatId: string): GroupRow | undefined {
  return db().prepare("SELECT * FROM groups WHERE id = ?").get(chatId) as GroupRow | undefined;
}

/** Count an inbound message (never its content) and note who's active, as a keyed hash. */
export function recordInbound(chatId: string, senderId: string, now = Date.now()): void {
  const hash = memberHash(senderId);
  tx(() => {
    db().prepare("UPDATE groups SET last_activity_at = ? WHERE id = ?").run(now, chatId);
    db()
      .prepare("INSERT INTO members (group_id, member_hash, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?) ON CONFLICT(group_id, member_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at")
      .run(chatId, hash, now, now);
    db()
      .prepare("INSERT INTO message_counts (group_id, day, inbound) VALUES (?, ?, 1) ON CONFLICT(group_id, day) DO UPDATE SET inbound = inbound + 1")
      .run(chatId, utcDay(now));
  });
}

export function setMuted(chatId: string, muted: boolean): void {
  db().prepare("UPDATE groups SET nudges_muted = ? WHERE id = ?").run(muted ? 1 : 0, chatId);
}

export function setOptedOut(chatId: string, optedOut: boolean): void {
  db().prepare("UPDATE groups SET opted_out = ? WHERE id = ?").run(optedOut ? 1 : 0, chatId);
}

// ---- games ---------------------------------------------------------------------------

export function getGameBySlug(slug: string): GameRow | undefined {
  return db().prepare("SELECT * FROM games WHERE slug = ?").get(slug) as GameRow | undefined;
}

export function getGame(id: string): GameRow | undefined {
  return db().prepare("SELECT * FROM games WHERE id = ?").get(id) as GameRow | undefined;
}

function activeGame(chatId: string): GameRow | undefined {
  return db()
    .prepare(`SELECT * FROM games WHERE group_id = ? AND status IN ('starting','live') ORDER BY created_at DESC LIMIT 1`)
    .get(chatId) as GameRow | undefined;
}

function scheduledGame(chatId: string): GameRow | undefined {
  return db()
    .prepare(`SELECT * FROM games WHERE group_id = ? AND status = 'scheduled' ORDER BY scheduled_for LIMIT 1`)
    .get(chatId) as GameRow | undefined;
}

function insertGame(chatId: string, kind: GameKind, theme: string | null, status: GameRow["status"], scheduledFor: number | null): GameRow {
  const id = `r_${newSecret(9)}`;
  const slug = newSecret(8);
  db()
    .prepare("INSERT INTO games (id, slug, group_id, kind, theme, status, scheduled_for, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, slug, chatId, kind, theme, status, scheduledFor, Date.now());
  return getGame(id)!;
}

/** Spin up a room for an existing game row and mark it live. */
async function launch(game: GameRow): Promise<GameRow> {
  const roomSecret = newSecret();
  const roomKey = newSecret(12);
  db()
    .prepare("UPDATE games SET status = 'starting', room_secret_hash = ?, room_key = ? WHERE id = ?")
    .run(sha256(roomSecret), roomKey, game.id);
  const provider = await roomProvider();
  try {
    const handle = await provider.create({
      roomId: game.id,
      kind: game.kind as GameKind,
      theme: game.theme,
      roomSecret,
      roomKey,
      resultsUrl: gameLink(game.slug),
    });
    db()
      .prepare("UPDATE games SET status = 'live', provider = ?, provider_ref = ?, room_url = ?, started_at = ? WHERE id = ?")
      .run(provider.name, handle.ref, handle.url, Date.now(), game.id);
  } catch (e) {
    db().prepare("UPDATE games SET status = 'failed', error = ? WHERE id = ?").run(String((e as Error).message).slice(0, 500), game.id);
    throw e;
  }
  return getGame(game.id)!;
}

export async function startGameNow(chatId: string, kind: GameKind, theme: string | null): Promise<void> {
  if (kind !== "who-said-it") {
    await sendText(chatId, `${GAME_TITLES[kind]} is coming soon! Starting Who Said It? instead.`);
    kind = "who-said-it";
  }
  // Check + insert in one synchronous block so two quick /play messages make one room.
  const existing = activeGame(chatId);
  if (existing) {
    await sendTextAndLink(chatId, `A game is already going! Jump in 👇`, gameLink(existing.slug));
    return;
  }
  const scheduled = scheduledGame(chatId);
  const game = scheduled
    ? (db().prepare("UPDATE games SET status = 'starting', theme = COALESCE(?, theme) WHERE id = ?").run(theme, scheduled.id), getGame(scheduled.id)!)
    : insertGame(chatId, kind, theme, "starting", null);
  try {
    await launch(game);
  } catch (e) {
    console.error("[games] failed to start room", e);
    await sendText(chatId, "Hmm, I couldn't open a game room just now. Try /play again in a minute?");
    return;
  }
  const themeLine = game.theme ? ` Theme: "${game.theme}".` : "";
  await sendTextAndLink(chatId, `🎄 ${GAME_TITLES[kind]} is live!${themeLine} Tap to join 👇`, gameLink(game.slug), `start:${game.id}`);
}

export async function scheduleGameNight(chatId: string, at: number, now = Date.now()): Promise<void> {
  const existing = scheduledGame(chatId);
  if (existing) db().prepare("UPDATE games SET status = 'canceled' WHERE id = ?").run(existing.id);
  const game = insertGame(chatId, "who-said-it", null, "scheduled", at);
  const when = formatWhen(at, config.defaultTimeZone, now);
  const res = await sendText(
    chatId,
    `🎄 Game night ${when}! 👍 this message if you're in. I'll drop the link when it's time.${existing ? " (Replaces the earlier one.)" : ""}`,
  );
  if (res.ok) db().prepare("UPDATE games SET rsvp_message_id = ? WHERE id = ?").run(res.messageId, game.id);
}

export async function cancelScheduled(chatId: string): Promise<void> {
  const existing = scheduledGame(chatId);
  if (!existing) {
    await sendText(chatId, "Nothing's scheduled. /gamenight fri 9pm to set one up!");
    return;
  }
  db().prepare("UPDATE games SET status = 'canceled' WHERE id = ?").run(existing.id);
  await sendText(chatId, "Game night canceled. Rain check! 🌧️");
}

export function recordRsvp(messageId: string, senderId: string, added: boolean): boolean {
  const game = db().prepare("SELECT * FROM games WHERE rsvp_message_id = ?").get(messageId) as GameRow | undefined;
  if (!game) return false;
  const hash = memberHash(senderId);
  if (added) {
    db().prepare("INSERT OR IGNORE INTO rsvps (game_id, member_hash, created_at) VALUES (?, ?, ?)").run(game.id, hash, Date.now());
  } else {
    db().prepare("DELETE FROM rsvps WHERE game_id = ? AND member_hash = ?").run(game.id, hash);
  }
  return true;
}

function rsvpCount(gameId: string): number {
  return (db().prepare("SELECT COUNT(*) AS n FROM rsvps WHERE game_id = ?").get(gameId) as { n: number }).n;
}

/** Called by the scheduler when a scheduled game night's time arrives. */
export async function launchScheduled(game: GameRow): Promise<void> {
  // Claim it first so a slow launch isn't picked up twice by the next tick.
  const claimed = db().prepare("UPDATE games SET status = 'starting' WHERE id = ? AND status = 'scheduled'").run(game.id);
  if (Number(claimed.changes) === 0) return;
  const group = getGroup(game.group_id);
  if (!group || group.opted_out) {
    db().prepare("UPDATE games SET status = 'canceled' WHERE id = ?").run(game.id);
    return;
  }
  try {
    await launch(game);
  } catch (e) {
    console.error("[games] scheduled launch failed", e);
    await sendText(game.group_id, "Game night is here but I couldn't open a room 😬 Try /play in a minute.");
    return;
  }
  const n = rsvpCount(game.id);
  const crowd = n >= 2 ? `${n} of you said you're in. ` : "";
  await sendTextAndLink(game.group_id, `🎄 It's game night! ${crowd}Tap to join 👇`, gameLink(game.slug), `launch:${game.id}`);
}

// ---- results ---------------------------------------------------------------------------

export type ResultsOutcome = "ok" | "unauthorized" | "not_found" | "duplicate";

export function verifyRoomSecret(game: GameRow, presented: string): boolean {
  if (!game.room_secret_hash || !presented) return false;
  const a = Buffer.from(sha256(presented), "hex");
  const b = Buffer.from(game.room_secret_hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function recordResults(gameId: string, presentedSecret: string, summary: GameSummary): Promise<ResultsOutcome> {
  const game = getGame(gameId);
  if (!game) return "not_found";
  if (!verifyRoomSecret(game, presentedSecret)) return "unauthorized";
  if (game.status === "finished") return "duplicate";

  const group = getGroup(game.group_id)!;
  const now = Date.now();
  tx(() => {
    db()
      .prepare("UPDATE games SET status = 'finished', ended_at = ?, summary_json = ? WHERE id = ?")
      .run(now, JSON.stringify(summary), game.id);
    db().prepare("UPDATE groups SET first_game_at = COALESCE(first_game_at, ?) WHERE id = ?").run(game.started_at ?? now, game.group_id);
    const insert = db().prepare(
      "INSERT OR REPLACE INTO results (game_id, group_id, season, player_key, player_name, score, rank) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const s of summary.standings) {
      insert.run(game.id, game.group_id, group.season, s.name.trim().toLowerCase(), s.name, s.score, s.rank);
    }
  });

  if (summary.roundsPlayed > 0) {
    await sendTextAndLink(game.group_id, formatResults(summary), gameLink(game.slug), `results:${game.id}`);
  }
  void destroyRoom(game.id);
  return "ok";
}

export async function destroyRoom(gameId: string): Promise<void> {
  const game = getGame(gameId);
  if (!game?.provider_ref) return;
  try {
    const provider = await roomProvider();
    await provider.destroy(game.provider_ref);
    db().prepare("UPDATE games SET room_url = NULL WHERE id = ?").run(gameId);
  } catch (e) {
    console.error(`[games] failed to destroy room ${gameId}`, e);
  }
}

/** Rooms past their max duration get torn down even if nobody finished the game. */
export async function expireRooms(now = Date.now()): Promise<void> {
  const stale = db()
    .prepare(`SELECT * FROM games WHERE status IN ('starting','live') AND COALESCE(started_at, created_at) < ?`)
    .all(now - config.roomMaxDurationMs) as unknown as GameRow[];
  for (const game of stale) {
    db().prepare("UPDATE games SET status = 'expired', ended_at = ? WHERE id = ?").run(now, game.id);
    await destroyRoom(game.id);
  }
}

// ---- leaderboard -----------------------------------------------------------------------

export interface BoardRow {
  name: string;
  points: number;
  wins: number;
  games: number;
}

export function leaderboard(chatId: string, season?: number): BoardRow[] {
  const s = season ?? getGroup(chatId)?.season ?? 1;
  return db()
    .prepare(
      `SELECT
         (SELECT player_name FROM results r2 WHERE r2.group_id = r.group_id AND r2.player_key = r.player_key ORDER BY rowid DESC LIMIT 1) AS name,
         SUM(score) AS points, SUM(rank = 1) AS wins, COUNT(*) AS games
       FROM results r WHERE group_id = ? AND season = ?
       GROUP BY player_key ORDER BY wins DESC, points DESC LIMIT 20`,
    )
    .all(chatId, s) as unknown as BoardRow[];
}

export function scoresText(chatId: string): string {
  const rows = leaderboard(chatId).slice(0, 5);
  if (rows.length === 0) return "No games yet this season. /play to get on the board!";
  const medals = ["🥇", "🥈", "🥉", "4.", "5."];
  return [
    "🏆 Season leaderboard",
    ...rows.map((r, i) => `${medals[i]} ${r.name}: ${r.wins} win${r.wins === 1 ? "" : "s"}, ${r.points} pts`),
  ].join("\n");
}

export function latestGameSlug(chatId: string): string | null {
  const row = db()
    .prepare("SELECT slug FROM games WHERE group_id = ? AND status = 'finished' ORDER BY ended_at DESC LIMIT 1")
    .get(chatId) as { slug: string } | undefined;
  return row?.slug ?? null;
}

export { LIVE_STATUSES };
