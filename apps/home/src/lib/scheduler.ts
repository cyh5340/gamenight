// In-process scheduler: launches scheduled game nights, expires stale rooms, sends nudges.
// Started once from instrumentation.ts. State lives in SQLite, so a restart loses nothing.

import { config } from "./config";
import { db, type GameRow, type GroupRow } from "./db";
import { expireRooms, launchScheduled, reapIdleGames, recoverInFlightGames, settleCredits } from "./games";
import { sendText } from "./messenger";
import { syncRepoLibrary } from "./library";
import { bakeImageIfNeeded, resetImageIfBaseChanged } from "./image";

const TICK_MS = 15_000;
const NUDGE_CHECK_MS = 10 * 60_000;
const DAY = 24 * 60 * 60 * 1000;

const NUDGES = [
  "It's been quiet in here 👀 Quick round of Who Said It? Type /play",
  "Chat's been sleepy. 5-minute game to wake it up? /play 🎄",
  "Nobody's said anything in days. Suspicious. /play to settle it 🕵️",
];

type GlobalWithScheduler = typeof globalThis & { __gamenightScheduler?: NodeJS.Timeout };

let running = false;
let lastNudgeCheck = 0;
let lastIdleCheck = 0;
const IDLE_CHECK_MS = 60_000;

export function startScheduler(): void {
  const g = globalThis as GlobalWithScheduler;
  if (g.__gamenightScheduler) return;
  g.__gamenightScheduler = setInterval(() => void tick(), TICK_MS);
  console.log("[scheduler] started");
  try {
    resetImageIfBaseChanged();
    const lib = syncRepoLibrary();
    console.log(`[library] synced: ${lib.added.length} added, ${lib.updated.length} updated, ${lib.retired} retired`);
  } catch (e) {
    console.error("[library] sync failed", e);
  }
  void recoverInFlightGames()
    .catch((e) => console.error("[scheduler] recovery failed", e))
    .finally(() => void tick());
}

export async function tick(now = Date.now()): Promise<void> {
  if (running) return;
  running = true;
  try {
    const due = db()
      .prepare("SELECT * FROM games WHERE status = 'scheduled' AND scheduled_for <= ? ORDER BY scheduled_for")
      .all(now) as unknown as GameRow[];
    for (const game of due) {
      // Way overdue (e.g. server was down): don't post a stale "it's time!" hours later.
      if (now - (game.scheduled_for ?? now) > 2 * 60 * 60 * 1000) {
        db().prepare("UPDATE games SET status = 'canceled', error = 'missed' WHERE id = ?").run(game.id);
        continue;
      }
      await launchScheduled(game);
    }
    await expireRooms(now);
    if (now - lastIdleCheck >= IDLE_CHECK_MS) {
      lastIdleCheck = now;
      await reapIdleGames(now);
      await settleCredits(now);
      // New or changed library games go into the VM image (takes minutes; runs on its own).
      void bakeImageIfNeeded(now);
    }
    if (now - lastNudgeCheck >= NUDGE_CHECK_MS) {
      lastNudgeCheck = now;
      await nudgeQuietGroups(now);
    }
  } catch (e) {
    console.error("[scheduler] tick failed", e);
  } finally {
    running = false;
  }
}

function localHour(now: number): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: config.defaultTimeZone, hour: "numeric", hourCycle: "h23" }).format(now));
}

/**
 * At most one nudge per group per NUDGE_EVERY_DAYS, only after NUDGE_AFTER_DAYS of silence,
 * never to muted or opted-out groups, and never twice in a row without anyone replying
 * (Linq best practices: don't bombard non-responders). Only during daytime.
 */
export function groupsToNudge(now: number): GroupRow[] {
  return db()
    .prepare(
      `SELECT g.* FROM groups g
       WHERE g.nudges_muted = 0 AND g.opted_out = 0 AND g.is_fake = 0
         AND g.last_activity_at IS NOT NULL AND g.last_activity_at < ?
         AND (g.last_nudge_at IS NULL OR (g.last_nudge_at < ? AND g.last_activity_at > g.last_nudge_at))
         AND NOT EXISTS (SELECT 1 FROM games WHERE group_id = g.id AND status IN ('scheduled','designing','building','live'))`,
    )
    .all(now - config.nudgeAfterDays * DAY, now - config.nudgeEveryDays * DAY) as unknown as GroupRow[];
}

async function nudgeQuietGroups(now: number): Promise<void> {
  const hour = localHour(now);
  if (hour < 11 || hour >= 20) return;
  for (const group of groupsToNudge(now)) {
    db().prepare("UPDATE groups SET last_nudge_at = ? WHERE id = ?").run(now, group.id);
    await sendText(group.id, NUDGES[Math.floor(now / DAY) % NUDGES.length]!);
  }
}
