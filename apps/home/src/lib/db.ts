// SQLite via Node's built-in node:sqlite (no native build step on the sandbox).
// Lives in ~/gamenight-data by default, never /tmp (cleared when a Luxor session snapshots).
//
// Privacy: no message text, no phone numbers. Members are stored as keyed hashes of the
// Linq handle id; per-group message activity is stored as daily counts only.

import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config, requireHashSecret } from "./config";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,               -- Linq chat id
  created_at INTEGER NOT NULL,
  intro_sent INTEGER NOT NULL DEFAULT 0,
  first_game_at INTEGER,
  last_activity_at INTEGER,          -- last inbound message from a member
  last_nudge_at INTEGER,
  nudges_muted INTEGER NOT NULL DEFAULT 0,
  opted_out INTEGER NOT NULL DEFAULT 0,
  season INTEGER NOT NULL DEFAULT 1,
  is_fake INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS members (
  group_id TEXT NOT NULL REFERENCES groups(id),
  member_hash TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, member_hash)
);

CREATE TABLE IF NOT EXISTS message_counts (
  group_id TEXT NOT NULL REFERENCES groups(id),
  day TEXT NOT NULL,                 -- YYYY-MM-DD (UTC)
  inbound INTEGER NOT NULL DEFAULT 0,
  outbound INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, day)
);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,               -- also the room id
  slug TEXT NOT NULL UNIQUE,         -- unguessable public link id: /g/:slug
  group_id TEXT NOT NULL REFERENCES groups(id),
  kind TEXT NOT NULL,
  theme TEXT,
  status TEXT NOT NULL,              -- scheduled | designing | building | live | finished | failed | expired | canceled
  scheduled_for INTEGER,
  rsvp_message_id TEXT,
  room_secret_hash TEXT,
  room_key TEXT,
  provider TEXT,
  provider_ref TEXT,
  room_url TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  link_opens INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS games_group ON games(group_id, created_at);
CREATE INDEX IF NOT EXISTS games_status ON games(status, scheduled_for);
CREATE INDEX IF NOT EXISTS games_rsvp ON games(rsvp_message_id);

CREATE TABLE IF NOT EXISTS rsvps (
  game_id TEXT NOT NULL REFERENCES games(id),
  member_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (game_id, member_hash)
);

CREATE TABLE IF NOT EXISTS results (
  game_id TEXT NOT NULL REFERENCES games(id),
  group_id TEXT NOT NULL,
  season INTEGER NOT NULL,
  player_key TEXT NOT NULL,          -- lowercased display name: how the season board groups people
  player_name TEXT NOT NULL,
  score INTEGER NOT NULL,
  rank INTEGER NOT NULL,
  PRIMARY KEY (game_id, player_key)
);

-- Game library: every fresh build that passes the checks is saved here and can be re-themed
-- (new game.config.json) for other people without another code build.
CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  source_game_id TEXT,
  title TEXT NOT NULL,
  style TEXT NOT NULL,               -- arcade | party
  mechanic TEXT NOT NULL,            -- one line: what you actually do
  min_players INTEGER NOT NULL DEFAULT 1,
  max_players INTEGER NOT NULL DEFAULT 16,
  default_config TEXT NOT NULL,      -- the game.config.json it was built with
  archive_path TEXT NOT NULL,        -- code tarball on this machine (no node_modules)
  created_at INTEGER NOT NULL,
  uses INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1
);

-- Credits: every change to a chat's balance, in millicents (1/1000 of a cent). Charges are negative.
CREATE TABLE IF NOT EXISTS credit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL REFERENCES groups(id),
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,                -- grant | topup | vm_running | vm_paused | build | retheme | adjust
  amount INTEGER NOT NULL,           -- millicents, + adds credit, - spends it
  detail TEXT
);
CREATE INDEX IF NOT EXISTS credit_events_group ON credit_events(group_id, at);

CREATE TABLE IF NOT EXISTS chat_kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS chat_lists (
  key TEXT NOT NULL,
  seq INTEGER NOT NULL,
  value TEXT NOT NULL,
  expires_at INTEGER,
  PRIMARY KEY (key, seq)
);
CREATE TABLE IF NOT EXISTS chat_subscriptions (
  thread_id TEXT PRIMARY KEY
);

-- Dev-only: transcript for the fake-chat page. Real Linq traffic is never written here.
CREATE TABLE IF NOT EXISTS fake_messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  direction TEXT NOT NULL,           -- inbound | outbound
  sender TEXT NOT NULL,
  parts_json TEXT NOT NULL,
  reactions_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fake_messages_chat ON fake_messages(chat_id, created_at);
`;

type GlobalWithDb = typeof globalThis & { __gamenightDb?: DatabaseSync };

/** One connection per process (survives Next.js dev hot reloads). */
export function db(): DatabaseSync {
  const g = globalThis as GlobalWithDb;
  if (!g.__gamenightDb) {
    mkdirSync(config.dataDir, { recursive: true });
    const file = process.env.DATABASE_FILE || join(config.dataDir, "gamenight.sqlite");
    const conn = new DatabaseSync(file);
    conn.exec(SCHEMA);
    migrate(conn);
    g.__gamenightDb = conn;
  }
  return g.__gamenightDb;
}

/** For tests: use a fresh in-memory database. */
export function useMemoryDb(): DatabaseSync {
  const conn = new DatabaseSync(":memory:");
  conn.exec(SCHEMA);
  migrate(conn);
  (globalThis as GlobalWithDb).__gamenightDb = conn;
  return conn;
}

/** Additive column migrations (SQLite has no ADD COLUMN IF NOT EXISTS). */
function migrate(conn: DatabaseSync): void {
  // One VM per chat, paused when idle, plus the chat's credit balance.
  const gcols = new Set((conn.prepare("PRAGMA table_info(groups)").all() as { name: string }[]).map((c) => c.name));
  const addGroup = (name: string, type: string) => {
    if (!gcols.has(name)) conn.exec(`ALTER TABLE groups ADD COLUMN ${name} ${type}`);
  };
  addGroup("vm_ref", "TEXT"); // Luxor session id of the chat's VM
  addGroup("vm_url", "TEXT"); // its stable public URL (exposed game port)
  addGroup("vm_state", "TEXT NOT NULL DEFAULT 'none'"); // none | running | paused | deleted
  addGroup("vm_metered_at", "INTEGER"); // credits charged up to here
  addGroup("vm_last_active_at", "INTEGER"); // last time someone was connected or a game was set up
  addGroup("credits", "INTEGER NOT NULL DEFAULT 0"); // millicents
  addGroup("credits_granted", "INTEGER NOT NULL DEFAULT 0"); // starter credit given (once)
  addGroup("out_of_credit_at", "INTEGER"); // when the balance first hit zero (for the grace period)
  addGroup("credit_notice", "TEXT"); // last balance notice sent: low | empty | deleted
  addGroup("pay_token", "TEXT"); // unguessable id for the chat's credits page
  addGroup("plan", "TEXT NOT NULL DEFAULT 'free'"); // sets the default saved-games limit (config.plans)
  addGroup("saved_games_limit", "INTEGER"); // per-chat override of the plan's limit (null = plan default)
  addGroup("games_menu_at", "INTEGER"); // when /games was last shown (a bare number reply picks from it)
  // A chat's saved games: every game it made, replayable from /games. The playable copy lives
  // in the chat's VM (/home/tenki/saved/<id>); config + template rebuild it if that's gone.
  conn.exec(`CREATE TABLE IF NOT EXISTS saved_games (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id),
    source_game_id TEXT,
    title TEXT NOT NULL,
    tagline TEXT,
    template_id TEXT,
    config_json TEXT NOT NULL,
    art_queries TEXT,
    created_at INTEGER NOT NULL,
    last_played_at INTEGER NOT NULL,
    plays INTEGER NOT NULL DEFAULT 1
  )`);
  conn.exec("CREATE INDEX IF NOT EXISTS saved_games_group ON saved_games(group_id, last_played_at)");
  // Group codes (/group, then friends text "join CODE"). Only chat ids are kept, never phone
  // numbers: they're looked up from Linq when the group is created.
  conn.exec(`CREATE TABLE IF NOT EXISTS parties (
    code TEXT PRIMARY KEY,
    host_chat_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    group_chat_id TEXT
  )`);
  conn.exec(`CREATE TABLE IF NOT EXISTS party_members (
    code TEXT NOT NULL REFERENCES parties(code),
    dm_chat_id TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (code, dm_chat_id)
  )`);
  // Groups the bot started for someone (/group). Who asked is a keyed hash, never the number.
  conn.exec(`CREATE TABLE IF NOT EXISTS group_starts (
    requester TEXT NOT NULL,
    chat_id TEXT,
    invited INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`);
  // Library: where each game came from, and whether it's baked into the current VM image.
  const tcols = new Set((conn.prepare("PRAGMA table_info(templates)").all() as { name: string }[]).map((c) => c.name));
  const addTemplate = (name: string, type: string) => {
    if (!tcols.has(name)) conn.exec(`ALTER TABLE templates ADD COLUMN ${name} ${type}`);
  };
  addTemplate("source", "TEXT NOT NULL DEFAULT 'built'"); // library (hand-built, in the repo) | built (agent, from scratch) | online (agent, adapted from open source)
  addTemplate("source_url", "TEXT"); // online: the repo it was adapted from
  addTemplate("license", "TEXT"); // online: that repo's license (SPDX id)
  addTemplate("archive_hash", "TEXT"); // sha256 of the archive, to spot changed games
  addTemplate("baked_hash", "TEXT"); // archive_hash that's inside the current VM image (null = not baked)
  conn.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)");
  const cols = new Set((conn.prepare("PRAGMA table_info(games)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("title")) conn.exec("ALTER TABLE games ADD COLUMN title TEXT");
  if (!cols.has("spec_json")) conn.exec("ALTER TABLE games ADD COLUMN spec_json TEXT");
  // Build timing, for "ready in about N min" estimates.
  if (!cols.has("build_started_at")) conn.exec("ALTER TABLE games ADD COLUMN build_started_at INTEGER");
  if (!cols.has("ready_at")) conn.exec("ALTER TABLE games ADD COLUMN ready_at INTEGER");
  // Cost + idle tracking.
  if (!cols.has("last_active_at")) conn.exec("ALTER TABLE games ADD COLUMN last_active_at INTEGER");
  if (!cols.has("design_tokens")) conn.exec("ALTER TABLE games ADD COLUMN design_tokens INTEGER");
  if (!cols.has("build_tokens")) conn.exec("ALTER TABLE games ADD COLUMN build_tokens INTEGER");
  // fresh = Codex built new code; reuse = a library template with a new config.
  if (!cols.has("mode")) conn.exec("ALTER TABLE games ADD COLUMN mode TEXT");
  if (!cols.has("template_id")) conn.exec("ALTER TABLE games ADD COLUMN template_id TEXT");
  if (!cols.has("saved_game_id")) conn.exec("ALTER TABLE games ADD COLUMN saved_game_id TEXT"); // its entry in the chat's /games list
}

export function tx<T>(fn: () => T): T {
  const conn = db();
  conn.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    conn.exec("COMMIT");
    return out;
  } catch (e) {
    conn.exec("ROLLBACK");
    throw e;
  }
}

/** Keyed hash of a member identifier. The raw handle is never persisted. */
export function memberHash(handleId: string): string {
  return createHmac("sha256", requireHashSecret()).update(handleId).digest("base64url").slice(0, 22);
}

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// ---- typed rows -----------------------------------------------------------------

export interface GroupRow {
  id: string;
  created_at: number;
  intro_sent: number;
  first_game_at: number | null;
  last_activity_at: number | null;
  last_nudge_at: number | null;
  nudges_muted: number;
  opted_out: number;
  season: number;
  is_fake: number;
  vm_ref: string | null;
  vm_url: string | null;
  vm_state: "none" | "running" | "paused" | "deleted";
  vm_metered_at: number | null;
  vm_last_active_at: number | null;
  credits: number;
  credits_granted: number;
  out_of_credit_at: number | null;
  credit_notice: string | null;
  pay_token: string | null;
  plan: string;
  saved_games_limit: number | null;
  games_menu_at: number | null;
}

export interface TemplateRow {
  id: string;
  source_game_id: string | null;
  title: string;
  style: string;
  mechanic: string;
  min_players: number;
  max_players: number;
  default_config: string;
  archive_path: string;
  created_at: number;
  uses: number;
  failures: number;
  enabled: number;
  source: "library" | "built" | "online";
  source_url: string | null;
  license: string | null;
  archive_hash: string | null;
  baked_hash: string | null;
}

export interface SavedGameRow {
  id: string;
  group_id: string;
  source_game_id: string | null;
  title: string;
  tagline: string | null;
  template_id: string | null;
  config_json: string;
  art_queries: string | null;
  created_at: number;
  last_played_at: number;
  plays: number;
}

export function getSetting(key: string): string | null {
  return (db().prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  db().prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(key, value, Date.now());
}

export interface GameRow {
  id: string;
  slug: string;
  group_id: string;
  kind: string;
  theme: string | null;
  status: "scheduled" | "designing" | "building" | "live" | "finished" | "failed" | "expired" | "canceled";
  /** Title chosen by the Linq agent for a generated game. */
  title: string | null;
  spec_json: string | null;
  build_started_at: number | null;
  ready_at: number | null;
  last_active_at: number | null;
  design_tokens: number | null;
  build_tokens: number | null;
  mode: "fresh" | "reuse" | null;
  template_id: string | null;
  scheduled_for: number | null;
  rsvp_message_id: string | null;
  room_secret_hash: string | null;
  room_key: string | null;
  provider: string | null;
  provider_ref: string | null;
  room_url: string | null;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  link_opens: number;
  summary_json: string | null;
  error: string | null;
}
