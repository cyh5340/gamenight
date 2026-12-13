// All configuration comes from environment variables (see .env.example at the repo root).

import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

const env = process.env;

/** Fake chat mode: the bot talks to the dev fake-chat page instead of the real Linq API. */
export const FAKE_CHAT = env.FAKE_CHAT === "1";

/** Fixed dev-only secret so the fake chat and the adapter agree without setup. Never used with real Linq. */
const DEV_WEBHOOK_SECRET = "whsec_ZGV2LW9ubHktZ2FtZW5pZ2h0LWZha2UtY2hhdC1zZWNyZXQ=";

function required(name: string): string {
  const v = env[name];
  if (!v) throw new Error(`Missing required env var ${name}`);
  return v;
}

export const config = {
  /** Public base URL of the home server, e.g. the Luxor preview URL or http://192.168.1.5:3000. */
  publicUrl: (env.PUBLIC_URL || "http://localhost:3000").replace(/\/$/, ""),
  /** URL rooms use to reach the home server (may differ from publicUrl locally). */
  internalUrl: (env.INTERNAL_URL || env.PUBLIC_URL || "http://127.0.0.1:3000").replace(/\/$/, ""),
  dataDir: env.DATA_DIR || join(homedir(), "gamenight-data"),
  linq: {
    apiKey: FAKE_CHAT ? "fake-chat-key" : (env.LINQ_API_KEY ?? ""),
    webhookSecret: FAKE_CHAT ? DEV_WEBHOOK_SECRET : (env.LINQ_WEBHOOK_SECRET ?? ""),
    /** Fake mode points the real SDK at our own /dev/linq stand-in. */
    baseURL: FAKE_CHAT
      ? `${(env.INTERNAL_URL || "http://127.0.0.1:3000").replace(/\/$/, "")}/dev/linq/api/partner`
      : env.LINQ_BASE_URL || undefined,
  },
  roomProvider: (env.ROOM_PROVIDER || "local") as "local" | "luxor",
  /** Rooms clean themselves up after this long, no matter what. */
  roomMaxDurationMs: Number(env.ROOM_MAX_DURATION_MS || 2 * 60 * 60 * 1000),
  /** Pause a chat's VM after this long with nobody connected. */
  gameIdleMs: Number(env.GAME_IDLE_MS || 10 * 60 * 1000),
  /** A game in a chat VM ends after this long with nobody playing it (it's paused meanwhile). */
  gameKeepMs: Number(env.GAME_KEEP_MS || 24 * 60 * 60 * 1000),
  gameCpu: Number(env.GAME_CPU || 1),
  gameMemoryMb: Number(env.GAME_MEMORY_MB || 2048),
  /**
   * What chats are charged, in cents (stored as millicents). Defaults are Luxor list price
   * with a margin plus measured AI usage; set your own.
   */
  pricing: {
    /** Replaying a saved game (/games): no AI runs, so free by default. */
    replayCents: Number(env.PRICE_REPLAY_CENTS || 0),
    freeCreditsCents: Number(env.FREE_CREDITS_CENTS || 200),
    runningPerHourCents: Number(env.PRICE_RUNNING_PER_HOUR_CENTS || 12),
    pausedPerDayCents: Number(env.PRICE_PAUSED_PER_DAY_CENTS || 5),
    rethemeCents: Number(env.PRICE_RETHEME_CENTS || 5),
    freshBuildCents: Number(env.PRICE_FRESH_BUILD_CENTS || 50),
    /** Days a chat can sit at zero before its VM (and saved games) are deleted. */
    graceDays: Number(env.CREDIT_GRACE_DAYS || 3),
    /** Delete a chat's VM after this many days with no games, even with credit left. */
    inactiveDeleteDays: Number(env.VM_INACTIVE_DELETE_DAYS || 30),
  },
  /**
   * Plans: how many games a chat can keep in /games. PLAN_SAVED_GAMES is JSON, e.g.
   * {"free":5,"plus":20,"pro":100}. A chat's saved_games_limit overrides its plan.
   */
  plans: parsePlans(env.PLAN_SAVED_GAMES),
  /** /group: the bot starts a group for someone. Limits keep it from being used to spam. */
  groupStarts: {
    maxInvites: Number(env.GROUP_MAX_INVITES || 8),
    perPersonPerDay: Number(env.GROUP_STARTS_PER_DAY || 3),
    defaultCountryCode: env.DEFAULT_COUNTRY_CODE || "1",
  },
  limits: {
    /** Any games (re-themed or fresh) one chat may start per rolling 24h. */
    perChatGamesPerDay: Number(env.CHAT_GAMES_PER_DAY || 20),
    /** Games being set up at once across everyone (each holds a sandbox). */
    maxConcurrentStarts: Number(env.MAX_CONCURRENT_STARTS || 30),
    /** Fresh Codex builds one chat may start per rolling 24h. */
    perChatPerDay: Number(env.CHAT_BUILDS_PER_DAY || 5),
    /** Fresh Codex builds running at once across everyone. */
    maxConcurrentBuilds: Number(env.MAX_CONCURRENT_BUILDS || 8),
    /** Fresh Codex builds per rolling 24h across everyone: the hard AI-spend ceiling. */
    dailyBuildCap: Number(env.DAILY_BUILD_CAP || 150),
  },
  adminToken: env.ADMIN_TOKEN ?? "",
  /** Pepper for hashing member handles so raw identifiers are never stored. */
  hashSecret: env.HASH_SECRET ?? (FAKE_CHAT ? "dev-hash-secret" : ""),
  defaultTimeZone: env.DEFAULT_TZ || "America/Los_Angeles",
  nudgeAfterDays: Number(env.NUDGE_AFTER_DAYS || 5),
  nudgeEveryDays: Number(env.NUDGE_EVERY_DAYS || 7),
};

export function requireHashSecret(): string {
  if (!config.hashSecret) return required("HASH_SECRET");
  return config.hashSecret;
}

export function newSecret(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}

function parsePlans(raw: string | undefined): Record<string, number> {
  const fallback = { free: 5, plus: 20, pro: 100 };
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const plans = Object.fromEntries(Object.entries(parsed).filter(([, v]) => Number.isInteger(v) && (v as number) >= 0)) as Record<string, number>;
    return "free" in plans ? plans : { ...plans, free: fallback.free };
  } catch {
    console.warn("[config] PLAN_SAVED_GAMES isn't valid JSON; using defaults");
    return fallback;
  }
}
