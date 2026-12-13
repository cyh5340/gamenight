// Game lifecycle for a group: start now, schedule + RSVP, launch, results, expiry, leaderboard.

import { createHash, timingSafeEqual } from "node:crypto";
import { formatResults, GAME_TITLES, type GameKind, type GameSummary } from "@gamenight/shared";
import { config, newSecret } from "./config";
import { db, type SavedGameRow, memberHash, tx, utcDay, type GameRow, type GroupRow } from "./db";
import { chatHeadcount, sendText, sendTextAndLink } from "./messenger";
import { deleteChatVm, pauseChatVm, pruneGameCopies, saveGameCopy, stopChatGame } from "./chat-vm";
import { applyCredit, balance, centsToMc, creditCheck, creditsPageUrl, ensureCreditAccount, formatCredits, meterVm } from "./credits";
import { gameBuilder, type BuiltGame } from "./agents/luxor-agent";
import { customizeConfig, designGame, planGame } from "./agents/linq-agent";
import { searchOpenSourceGames } from "./online";
import { fetchGameAssets } from "./assets";
import { listSavedGames, markReplayed, saveGame, savedGameByNumber, savedGamesLimit } from "./saved-games";
import { getTemplate, listTemplates, markTemplateFailed, markTemplateUsed, mergeConfig, saveTemplate } from "./library";
import { estimateBuildMs, formatEta } from "./eta";
import { formatWhen } from "./when";

/** Build (12 min) + one repair pass (12 min) + tests + deploy, with margin. Past this a build is presumed dead. */
const BUILD_STALE_MS = 30 * 60_000;
/** On restart, in-flight builds younger than this are resumed; older ones get an apology. */
const RESUME_WINDOW_MS = 60 * 60_000;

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
//
// /play hands off between two agents:
//   Linq agent  (linq-agent.ts)  decides what game this group gets and writes the build prompt
//   Luxor agent (luxor-agent.ts) builds it in a sandbox, deploys it on an exposed port, returns the URL
// and then the Linq side shares the stable /g/:slug link in the chat.

const IN_FLIGHT = ["designing", "building", "live"] as const;

export function getGameBySlug(slug: string): GameRow | undefined {
  return db().prepare("SELECT * FROM games WHERE slug = ?").get(slug) as GameRow | undefined;
}

export function getGame(id: string): GameRow | undefined {
  return db().prepare("SELECT * FROM games WHERE id = ?").get(id) as GameRow | undefined;
}

function activeGame(chatId: string): GameRow | undefined {
  return db()
    .prepare(`SELECT * FROM games WHERE group_id = ? AND status IN ('designing','building','live') ORDER BY created_at DESC LIMIT 1`)
    .get(chatId) as GameRow | undefined;
}

function scheduledGame(chatId: string): GameRow | undefined {
  return db()
    .prepare(`SELECT * FROM games WHERE group_id = ? AND status = 'scheduled' ORDER BY scheduled_for LIMIT 1`)
    .get(chatId) as GameRow | undefined;
}

function insertGame(chatId: string, idea: string | null, status: GameRow["status"], scheduledFor: number | null): GameRow {
  const id = `r_${newSecret(9)}`;
  const slug = newSecret(8);
  db()
    .prepare("INSERT INTO games (id, slug, group_id, kind, theme, status, scheduled_for, created_at) VALUES (?, ?, ?, 'generated', ?, ?, ?, ?)")
    .run(id, slug, chatId, idea, status, scheduledFor, Date.now());
  return getGame(id)!;
}

export function displayTitle(game: GameRow): string {
  return game.title ?? GAME_TITLES[game.kind as GameKind] ?? "Game Night";
}

function recentTitles(chatId: string): string[] {
  const rows = db()
    .prepare("SELECT title, spec_json FROM games WHERE group_id = ? AND title IS NOT NULL ORDER BY created_at DESC LIMIT 5")
    .all(chatId) as { title: string; spec_json: string | null }[];
  return rows.map((r) => {
    let style = "";
    try {
      style = (JSON.parse(r.spec_json ?? "{}") as { style?: string }).style ?? "";
    } catch {
      /* older rows */
    }
    return style ? `${r.title} (${style})` : r.title;
  });
}

/** Estimated design + build time, from the last 10 successful builds. */
export function buildEta(): number {
  const rows = db()
    .prepare("SELECT ready_at - build_started_at AS ms FROM games WHERE ready_at IS NOT NULL AND build_started_at IS NOT NULL ORDER BY ready_at DESC LIMIT 10")
    .all() as { ms: number }[];
  return estimateBuildMs(rows.map((r) => r.ms));
}

function groupSize(chatId: string): number {
  return (db().prepare("SELECT COUNT(*) AS n FROM members WHERE group_id = ?").get(chatId) as { n: number }).n;
}

function localTime(now: number): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: config.defaultTimeZone, weekday: "long", hour: "numeric", minute: "2-digit" }).format(now);
}

/**
 * The whole pipeline for one game row: design (Linq agent) -> build + deploy (Luxor agent) -> share.
 * Runs in the background; every step is recorded on the row so /g/:slug can show progress.
 */
export interface ShareOptions {
  rsvps?: number;
  /** Library seeding: always build fresh, post nothing, shut the sandbox down once saved. */
  seed?: boolean;
}

async function generateAndShare(game: GameRow, opts: ShareOptions = {}): Promise<void> {
  const chatId = game.group_id;
  // Status changes only while the game is still in flight, so a /stop (status 'canceled') sticks.
  const setStatus = (status: GameRow["status"]) =>
    db().prepare("UPDATE games SET status = ? WHERE id = ? AND status IN ('designing','building')").run(status, game.id);
  const stopped = () => getGame(game.id)?.status === "canceled";
  const log = (stage: string, detail?: string) => console.log(`[games] ${game.id} ${stage}${detail ? `: ${detail}` : ""}`);

  try {
    // 1. Linq agent decides: re-theme a saved game, or build a new one.
    db().prepare("UPDATE games SET status = 'designing', started_at = ?, build_started_at = COALESCE(build_started_at, ?) WHERE id = ?").run(Date.now(), Date.now(), game.id);
    const builder = await gameBuilder();
    const canReuse = !opts.seed && typeof builder.deployTemplate === "function";
    const design = {
      idea: game.theme,
      // Real participants from Linq's chat record; members seen talking as a fallback.
      // Library seeds aren't a real chat: design them for a small group.
      headcount: opts.seed ? 4 : ((await chatHeadcount(chatId)) ?? Math.max(1, groupSize(chatId))),
      recentTitles: recentTitles(chatId),
      localTime: localTime(Date.now()),
    };
    const buildAllowed = opts.seed || (freshLimitReason(chatId) === null && creditCheck(chatId).canBuildFresh);
    // Games that fit this chat's size (the request may still ask for another count; the planner checks).
    const all = canReuse ? listTemplates() : [];
    const fitting = all.filter((t) => t.min_players <= design.headcount && design.headcount <= t.max_players);
    const catalog = (fitting.length ? fitting : all).map((t) => ({ id: t.id, title: t.title, style: t.style, mechanic: t.mechanic, minPlayers: t.min_players, maxPlayers: t.max_players }));
    if (!buildAllowed && catalog.length === 0) throw new LimitError(freshLimitReason(chatId)!);
    const plan = await planGame({ ...design, catalog, buildAllowed });
    db()
      .prepare("UPDATE games SET title = ?, spec_json = ?, design_tokens = ?, mode = ?, template_id = ? WHERE id = ?")
      .run(plan.title, JSON.stringify(plan), plan.tokens ?? null, plan.mode === "reuse" ? "reuse" : "fresh", plan.templateId, game.id);
    if (stopped()) return;

    // 2. Luxor agent puts it online.
    setStatus("building");
    const roomSecret = newSecret();
    const roomKey = newSecret(12);
    db().prepare("UPDATE games SET room_secret_hash = ?, room_key = ? WHERE id = ?").run(sha256(roomSecret), roomKey, game.id);
    const ctx = {
      roomId: game.id,
      roomKey,
      roomSecret,
      resultsUrl: gameLink(game.slug),
      // Games live in the chat's own VM; library seeds use one-off VMs.
      chatId: opts.seed ? undefined : chatId,
      onStarted: (ref: string, provider: string) => db().prepare("UPDATE games SET provider = ?, provider_ref = ? WHERE id = ?").run(provider, ref, game.id),
    };

    let built: BuiltGame | null = null;
    let { title, tagline } = plan;
    // What to keep in the chat's /games list once it's live.
    const keep: { templateId: string | null; configJson: string | null; artQueries: unknown[] | null } = { templateId: null, configJson: null, artQueries: null };
    const template = plan.mode === "reuse" && plan.templateId ? getTemplate(plan.templateId) : undefined;
    if (template && builder.deployTemplate) {
      try {
        const custom = await customizeConfig({ defaultConfig: template.default_config, plan, idea: game.theme });
        const merged = mergeConfig(JSON.parse(template.default_config), safeJson(custom.configJson)) as GameConfig;
        title = merged.title ?? title;
        tagline = merged.tagline ?? tagline;
        db().prepare("UPDATE games SET title = ?, design_tokens = COALESCE(design_tokens, 0) + ? WHERE id = ?").run(title, custom.tokens ?? 0, game.id);
        // This game's art and font, downloaded now, only for it (failures stay emoji / system font).
        const assets = await fetchGameAssets({ artStyle: merged.look?.artStyle, font: merged.look?.font, queries: custom.artQueries ?? [], tint: merged.palette?.accent });
        merged.art = assets.art;
        log("assets", `${Object.keys(assets.art.images ?? {}).length} images${assets.art.fontFamily ? `, font ${assets.art.fontFamily}` : ""}`);
        built = await builder.deployTemplate(template, JSON.stringify(merged, null, 2), ctx, log, assets.files);
        Object.assign(keep, { templateId: template.id, configJson: JSON.stringify(merged, null, 2), artQueries: custom.artQueries ?? null });
        markTemplateUsed(template.id);
      } catch (e) {
        if (stopped()) return;
        console.warn(`[games] ${game.id} re-theme of ${template.id} failed, ${buildAllowed ? "building fresh" : "giving up"}`, e);
        markTemplateFailed(template.id);
        await destroyRoom(game.id);
        if (!buildAllowed) throw e;
      }
    }
    if (!built) {
      // Fresh build (or the re-theme failed): a full design, then Codex writes the code.
      const spec = plan.mode === "build" ? plan : await designGame(design);
      title = spec.title;
      tagline = spec.tagline;
      db()
        .prepare("UPDATE games SET mode = 'fresh', template_id = NULL, title = ?, spec_json = ? WHERE id = ?")
        .run(spec.title, JSON.stringify(spec), game.id);
      // Nothing in the library fits: look for an open-source game with this mechanic to adapt.
      const query = (plan.mode === "build" && plan.searchQuery) || spec.mechanic;
      const sources = opts.seed ? [] : await searchOpenSourceGames(query);
      log("open-source candidates", sources.map((c) => c.fullName).join(", ") || "none");
      built = await builder.build(spec, { ...ctx, sources }, log);
      if (built.archive && built.defaultConfig) {
        const templateId = saveTemplate({
          source: built.adaptedFrom ? "online" : "built",
          sourceUrl: built.adaptedFrom?.url ?? null,
          license: built.adaptedFrom?.license ?? null,
          sourceGameId: game.id,
          title: spec.title,
          style: spec.style,
          mechanic: spec.mechanic,
          minPlayers: 1,
          maxPlayers: Math.max(spec.playerCount, 8),
          defaultConfig: built.defaultConfig,
          archive: built.archive,
        });
        log("saved to library", templateId);
        Object.assign(keep, { templateId, configJson: built.defaultConfig, artQueries: null });
      }
    }

    const went = db()
      .prepare("UPDATE games SET status = 'live', provider = ?, provider_ref = ?, room_url = ?, started_at = ?, ready_at = ?, last_active_at = ?, build_tokens = ? WHERE id = ? AND status = 'building'")
      .run(built.provider, built.ref, built.url, Date.now(), Date.now(), Date.now(), built.buildTokens ?? null, game.id);
    if (Number(went.changes) === 0) {
      // Stopped while building: don't post a link, just tear the new sandbox down.
      await builder.destroy(built.ref).catch(() => {});
      return;
    }
    if (!opts.seed) {
      const fresh = getGame(game.id)?.mode === "fresh";
      const cents = fresh ? config.pricing.freshBuildCents : config.pricing.rethemeCents;
      applyCredit(chatId, fresh ? "build" : "retheme", -centsToMc(cents), title);
    }
    if (opts.seed) {
      // Saved to the library; nobody will play this copy.
      db().prepare("UPDATE games SET status = 'finished', ended_at = ?, error = 'library seed' WHERE id = ?").run(Date.now(), game.id);
      await destroyRoom(game.id);
      return;
    }

    // 3. Keep it in the chat's /games list (making room if the chat is at its limit).
    let note = "";
    let savedId: string | null = null;
    if (ctx.chatId && keep.configJson) {
      const saved = saveGame({ chatId, sourceGameId: game.id, title, tagline, templateId: keep.templateId, configJson: keep.configJson, artQueries: keep.artQueries });
      savedId = saved.id;
      if (savedId) db().prepare("UPDATE games SET saved_game_id = ? WHERE id = ?").run(savedId, game.id);
      if (saved.evicted.length) note = `\n(Saved to /games. This chat keeps ${savedGamesLimit(getGroup(chatId)!)}, so "${saved.evicted.map((e) => e.title).join('", "')}" made room.)`;
    }

    // 4. Back to the chat with the stable link (never the raw preview URL).
    const crowd = (opts.rsvps ?? 0) >= 2 ? ` ${opts.rsvps} of you said you're in.` : "";
    await sendTextAndLink(chatId, `🎮 ${title} is ready! ${tagline}${crowd}\n/new for a different game · /stop to end it · /games for this chat's games${note}\nTap to join 👇`, gameLink(game.slug), `start:${game.id}`);
    // The playable copy on the chat VM (a replay starts from it in seconds).
    if (savedId) await keepCopy(chatId, savedId);
  } catch (e) {
    if (stopped()) return; // the build died because /stop closed its sandbox
    console.error(`[games] generation failed for ${game.id}`, e);
    db().prepare("UPDATE games SET status = 'failed', error = ? WHERE id = ?").run(String((e as Error).message).slice(0, 1000), game.id);
    await destroyRoom(game.id);
    if (opts.seed) return;
    await sendText(chatId, e instanceof LimitError ? e.message : "😵 The game I was building fell apart. Try /play again in a minute?");
  }
}

class LimitError extends Error {}

type GameConfig = { title?: string; tagline?: string; palette?: { accent?: string }; look?: { artStyle?: string; font?: string }; art?: unknown };

function safeJson(text: string): never | Parameters<typeof mergeConfig>[1] {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Library seeding (admin): build fresh games for these ideas, save them, post nothing. */
const SEED_CHAT = "library-seed";

export async function seedLibrary(ideas: string[]): Promise<string[]> {
  db().prepare("INSERT OR IGNORE INTO groups (id, created_at, intro_sent, is_fake) VALUES (?, ?, 1, 1)").run(SEED_CHAT, Date.now());
  const games = ideas.map((idea) => insertGame(SEED_CHAT, idea, "designing", null));
  // Two at a time: seeding is a one-off, but don't hog the fresh-build capacity.
  const queue = [...games];
  const worker = async () => {
    for (let g = queue.shift(); g; g = queue.shift()) await generateAndShare(g, { seed: true });
  };
  void Promise.all([worker(), worker()]);
  return games.map((g) => g.id);
}

/**
 * Ends the group's current game, whether it's still being designed/built or already live,
 * and shuts its sandbox down. Returns false if there was nothing to stop.
 */
export async function stopActiveGame(chatId: string): Promise<boolean> {
  const game = activeGame(chatId);
  if (!game) return false;
  db().prepare("UPDATE games SET status = 'canceled', ended_at = ?, error = 'stopped by /stop' WHERE id = ?").run(Date.now(), game.id);
  await destroyRoom(game.id);
  return true;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const countRows = (sql: string, ...args: (string | number)[]) => (db().prepare(sql).get(...args) as { n: number }).n;

/**
 * Capacity guards for starting any game (re-themes are cheap but still use a sandbox).
 * Returns the reply to send instead, or null if it may go ahead.
 */
export function startLimitReason(chatId: string | null, now = Date.now()): string | null {
  const inFlight = countRows(`SELECT COUNT(*) n FROM games WHERE status IN ('designing','building')`);
  if (inFlight >= config.limits.maxConcurrentStarts) {
    return "🧑‍🍳 Lots of games cooking right now! Try again in a few minutes.";
  }
  if (chatId) {
    const mine = countRows(`SELECT COUNT(*) n FROM games WHERE group_id = ? AND build_started_at > ?`, chatId, now - DAY_MS);
    if (mine >= config.limits.perChatGamesPerDay) {
      return `🙈 That's ${config.limits.perChatGamesPerDay} games today, the daily max. Back tomorrow!`;
    }
  }
  return null;
}

/**
 * Spend guards for fresh Codex builds (the expensive path). When hit, the planner must
 * re-theme a library game instead. Null means a fresh build is allowed.
 */
export function freshLimitReason(chatId: string | null, now = Date.now()): string | null {
  const fresh = `mode = 'fresh'`;
  if (countRows(`SELECT COUNT(*) n FROM games WHERE ${fresh} AND status IN ('designing','building')`) >= config.limits.maxConcurrentBuilds) {
    return "🧑‍🍳 Lots of games cooking right now! Try again in a few minutes.";
  }
  if (countRows(`SELECT COUNT(*) n FROM games WHERE ${fresh} AND build_started_at > ?`, now - DAY_MS) >= config.limits.dailyBuildCap) {
    return "🎄 Game Night is at capacity for today. Try again tomorrow!";
  }
  if (chatId && countRows(`SELECT COUNT(*) n FROM games WHERE ${fresh} AND group_id = ? AND build_started_at > ?`, chatId, now - DAY_MS) >= config.limits.perChatPerDay) {
    return `🙈 That's ${config.limits.perChatPerDay} brand-new games today, the daily max. Back tomorrow!`;
  }
  return null;
}

export async function startGameNow(chatId: string, idea: string | null): Promise<void> {
  // Check + insert in one synchronous block so two quick /play messages make one game.
  const existing = activeGame(chatId);
  if (existing) {
    if (existing.status === "live") {
      await sendTextAndLink(chatId, "A game is already going! Jump in 👇 (or /new for a different one)", gameLink(existing.slug));
    } else {
      await sendText(chatId, "Still cooking the last one, hang tight 🧑‍🍳 (/stop to cancel it, /new to start over)");
    }
    return;
  }
  const limited = startLimitReason(chatId);
  if (limited) {
    await sendText(chatId, limited);
    return;
  }
  ensureCreditAccount(chatId);
  if (!creditCheck(chatId).canPlay) {
    await sendTextAndLink(chatId, `🪫 This chat is out of Game Night credit (${formatCredits(balance(chatId))}). Anyone here can top up 👇`, creditsPageUrl(chatId));
    return;
  }
  const scheduled = scheduledGame(chatId);
  if (scheduled) db().prepare("UPDATE games SET status = 'designing', theme = COALESCE(?, theme) WHERE id = ?").run(idea, scheduled.id);
  const game = scheduled ? getGame(scheduled.id)! : insertGame(chatId, idea, "designing", null);
  db().prepare("UPDATE games SET build_started_at = ? WHERE id = ?").run(Date.now(), game.id);
  // Reply right away, before any AI work, with an honest time estimate.
  await sendText(chatId, `🎨 Got it! Making your game${idea ? "" : ", my pick"}. It'll be ready in ${formatEta(buildEta())}; I'll text the link here. (/stop cancels, /help for commands)`);
  void generateAndShare(game);
}

/** Copy the game now running in the chat VM into its saved slot, and drop copies no longer listed. */
async function keepCopy(chatId: string, savedId: string): Promise<void> {
  try {
    await saveGameCopy(chatId, savedId);
    await pruneGameCopies(chatId, listSavedGames(chatId).map((g) => g.id));
  } catch (e) {
    console.warn(`[games] couldn't keep a copy of ${savedId}`, (e as Error).message);
  }
}

/** "/play 2" or a number after /games: replay one of the chat's saved games. No AI runs. */
export async function playSavedGame(chatId: string, n: number): Promise<void> {
  const saved = savedGameByNumber(chatId, n);
  if (!saved) {
    const count = listSavedGames(chatId).length;
    await sendText(chatId, count ? `There's no #${n}. /games shows this chat's ${count} game${count === 1 ? "" : "s"}.` : "No saved games yet. /play makes one!");
    return;
  }
  const existing = activeGame(chatId);
  if (existing && existing.status !== "live") {
    await sendText(chatId, "Still cooking the last one, hang tight 🧑‍🍳 (/stop to cancel it)");
    return;
  }
  const limited = startLimitReason(chatId);
  if (limited) {
    await sendText(chatId, limited);
    return;
  }
  ensureCreditAccount(chatId);
  if (!creditCheck(chatId).canPlay) {
    await sendTextAndLink(chatId, `🪫 This chat is out of Game Night credit (${formatCredits(balance(chatId))}). Anyone here can top up 👇`, creditsPageUrl(chatId));
    return;
  }
  // Replacing the live game is what picking another one means.
  if (existing) await stopActiveGame(chatId);
  const game = insertGame(chatId, saved.title, "building", null);
  db()
    .prepare("UPDATE games SET build_started_at = ?, title = ?, mode = 'saved', template_id = ?, saved_game_id = ? WHERE id = ?")
    .run(Date.now(), saved.title, saved.template_id, saved.id, game.id);
  await sendText(chatId, `🔁 Loading ${saved.title}… a few seconds.`);
  void replayAndShare(getGame(game.id)!, saved);
}

async function replayAndShare(game: GameRow, saved: SavedGameRow): Promise<void> {
  const chatId = game.group_id;
  const stopped = () => getGame(game.id)?.status === "canceled";
  const log = (stage: string, detail?: string) => console.log(`[games] ${game.id} ${stage}${detail ? `: ${detail}` : ""}`);
  try {
    const builder = await gameBuilder();
    const roomSecret = newSecret();
    const roomKey = newSecret(12);
    db().prepare("UPDATE games SET room_secret_hash = ?, room_key = ? WHERE id = ?").run(sha256(roomSecret), roomKey, game.id);
    const ctx = {
      roomId: game.id,
      roomKey,
      roomSecret,
      resultsUrl: gameLink(game.slug),
      chatId,
      onStarted: (ref: string, provider: string) => db().prepare("UPDATE games SET provider = ?, provider_ref = ? WHERE id = ?").run(provider, ref, game.id),
    };
    // The copy on the chat VM, else rebuild it from its library game + saved config (no AI).
    let built = builder.replaySaved ? await builder.replaySaved(saved.id, ctx, log) : null;
    const template = !built && saved.template_id ? getTemplate(saved.template_id) : undefined;
    if (!built && template && builder.deployTemplate) {
      log("no saved copy; rebuilding from the library game");
      const config = JSON.parse(saved.config_json) as GameConfig;
      const assets = await fetchGameAssets({ artStyle: config.look?.artStyle, font: config.look?.font, queries: JSON.parse(saved.art_queries ?? "[]"), tint: config.palette?.accent });
      config.art = assets.art;
      built = await builder.deployTemplate(template, JSON.stringify(config, null, 2), ctx, log, assets.files);
      void keepCopy(chatId, saved.id);
    }
    if (!built) throw new Error("saved game can't be restored (its library game is gone)");
    const went = db()
      .prepare("UPDATE games SET status = 'live', provider = ?, provider_ref = ?, room_url = ?, started_at = ?, ready_at = ?, last_active_at = ? WHERE id = ? AND status = 'building'")
      .run(built.provider, built.ref, built.url, Date.now(), Date.now(), Date.now(), game.id);
    if (Number(went.changes) === 0 || stopped()) return;
    markReplayed(saved.id);
    if (config.pricing.replayCents > 0) applyCredit(chatId, "retheme", -centsToMc(config.pricing.replayCents), `replay: ${saved.title}`);
    await sendTextAndLink(chatId, `🎮 ${saved.title} is back!${saved.tagline ? ` ${saved.tagline}` : ""}\n/games for the others · /stop to end it\nTap to join 👇`, gameLink(game.slug), `start:${game.id}`);
  } catch (e) {
    if (stopped()) return;
    console.error(`[games] replay failed for ${game.id}`, e);
    db().prepare("UPDATE games SET status = 'failed', error = ? WHERE id = ?").run(String((e as Error).message).slice(0, 1000), game.id);
    await sendText(chatId, `😵 Couldn't bring back ${saved.title}. /play makes a fresh one.`);
  }
}

export async function scheduleGameNight(chatId: string, at: number, now = Date.now()): Promise<void> {
  const existing = scheduledGame(chatId);
  if (existing) db().prepare("UPDATE games SET status = 'canceled' WHERE id = ?").run(existing.id);
  const game = insertGame(chatId, null, "scheduled", at);
  const when = formatWhen(at, config.defaultTimeZone, now);
  const res = await sendText(
    chatId,
    `🎄 Game night ${when}! 👍 this message if you're in. I'll build you a fresh game and drop the link when it's time.${existing ? " (Replaces the earlier one.)" : ""}`,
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
  // Claim it first so a slow build isn't picked up twice by the next tick.
  const claimed = db().prepare("UPDATE games SET status = 'designing' WHERE id = ? AND status = 'scheduled'").run(game.id);
  if (Number(claimed.changes) === 0) return;
  const group = getGroup(game.group_id);
  if (!group || group.opted_out) {
    db().prepare("UPDATE games SET status = 'canceled' WHERE id = ?").run(game.id);
    return;
  }
  const limited = startLimitReason(null);
  if (limited) {
    db().prepare("UPDATE games SET status = 'canceled', error = 'capacity' WHERE id = ?").run(game.id);
    await sendText(game.group_id, limited);
    return;
  }
  db().prepare("UPDATE games SET build_started_at = ? WHERE id = ?").run(Date.now(), game.id);
  await sendText(game.group_id, `🎄 It's game night! Building you a fresh game now, ready in ${formatEta(buildEta())}.`);
  void generateAndShare(getGame(game.id)!, { rsvps: rsvpCount(game.id) });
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
  // A chat VM keeps serving the finished game: players are looking at the final standings and
  // may tap "Play again". It costs nothing extra: the VM pauses once everyone has left
  // (pauseIdleChatVms) and the chat's next game replaces it. Old per-game sandboxes go now.
  if (!inChatVm(game)) void destroyRoom(game.id);
  return "ok";
}

/** Is this game served by its chat's VM (as opposed to an old one-VM-per-game sandbox)? */
function inChatVm(game: GameRow): boolean {
  const g = getGroup(game.group_id);
  return !!g?.vm_ref && game.provider_ref === g.vm_ref;
}

/**
 * Can players (re)open this game? Live games, and finished ones still running in their chat's
 * VM (results screen, "Play again") as long as no newer game in that chat has replaced them.
 */
export function stillPlayable(game: GameRow): boolean {
  if (!game.room_url) return false;
  if (game.status === "live") return true;
  if (game.status !== "finished" || !inChatVm(game)) return false;
  const newer = db()
    .prepare(`SELECT 1 FROM games WHERE group_id = ? AND id != ? AND created_at > ? AND status IN ('designing','building','live','finished')`)
    .get(game.group_id, game.id, game.created_at);
  return !newer;
}

/**
 * End a game's process. In a chat VM, only the game process stops (the VM is the chat's and
 * is paused/deleted separately), and only if no newer game in that chat has taken over the
 * VM since, e.g. when an old game's results arrive late. Old per-game sandboxes are deleted.
 */
export async function destroyRoom(gameId: string): Promise<void> {
  const game = getGame(gameId);
  if (!game?.provider_ref) return;
  if (inChatVm(game)) {
    const newer = db()
      .prepare(`SELECT 1 FROM games WHERE group_id = ? AND id != ? AND created_at > ? AND status IN ('designing','building','live')`)
      .get(game.group_id, game.id, game.created_at);
    if (!newer) await stopChatGame(game.group_id);
    db().prepare("UPDATE games SET room_url = NULL WHERE id = ?").run(gameId);
    return;
  }
  try {
    const builder = await gameBuilder();
    await builder.destroy(game.provider_ref);
    db().prepare("UPDATE games SET room_url = NULL WHERE id = ?").run(gameId);
  } catch (e) {
    console.error(`[games] failed to destroy room ${gameId}`, e);
  }
}

/** Rooms past their max duration get torn down even if nobody finished the game. */
export async function expireRooms(now = Date.now()): Promise<void> {
  const live = db().prepare(`SELECT * FROM games WHERE status = 'live'`).all() as unknown as GameRow[];
  const stale = live.filter((game) =>
    inChatVm(game)
      ? // Paused with the VM in between; ends after GAME_KEEP_MS without anyone playing.
        now - (game.last_active_at ?? game.ready_at ?? game.created_at) > config.gameKeepMs
      : now - (game.started_at ?? game.created_at) > config.roomMaxDurationMs,
  );
  // A build running this long is hung: fail it, clean up, and tell the chat.
  const hung = db()
    .prepare(`SELECT * FROM games WHERE status IN ('designing','building') AND COALESCE(started_at, created_at) < ?`)
    .all(now - BUILD_STALE_MS) as unknown as GameRow[];
  for (const game of hung) {
    db().prepare("UPDATE games SET status = 'failed', error = 'build timed out' WHERE id = ?").run(game.id);
    await destroyRoom(game.id);
    await sendText(game.group_id, "😵 That game was taking way too long to build, so I scrapped it. Try /play again?");
  }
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

export { IN_FLIGHT };

/**
 * Builds run inside the server process, so a restart (e.g. a deploy) kills them mid-flight.
 * Called once at startup: resume recent in-flight games from the top (cleaning up any
 * half-built sandbox) so players still get their link; apologize for very old ones.
 */
export async function recoverInFlightGames(now = Date.now()): Promise<void> {
  const inFlight = db()
    .prepare(`SELECT * FROM games WHERE status IN ('designing','building') ORDER BY created_at`)
    .all() as unknown as GameRow[];
  for (const game of inFlight) {
    await destroyRoom(game.id);
    db().prepare("UPDATE games SET provider = NULL, provider_ref = NULL, room_url = NULL WHERE id = ?").run(game.id);
    if (now - (game.build_started_at ?? game.created_at) > RESUME_WINDOW_MS) {
      db().prepare("UPDATE games SET status = 'failed', error = 'interrupted by restart' WHERE id = ?").run(game.id);
      await sendText(game.group_id, "😵 Sorry, my server restarted while building your game. Text /play to get a fresh one!");
      continue;
    }
    console.log(`[games] resuming interrupted build ${game.id}`);
    // Restart the clock so the ETA stats and stuck-build timer measure this attempt.
    db().prepare("UPDATE games SET status = 'designing', build_started_at = ?, started_at = ? WHERE id = ?").run(now, now, game.id);
    void generateAndShare(getGame(game.id)!, { seed: game.group_id === SEED_CHAT });
  }
}

/**
 * Abandoned games are the biggest Luxor cost. Every minute, ask each live game how many
 * sockets are connected (/healthz, enforced by the platform check) and shut down any that
 * have had nobody for GAME_IDLE_MS. Unreachable counts as nobody.
 */
export async function reapIdleGames(now = Date.now()): Promise<void> {
  await pauseIdleChatVms(now);
  const live = (db().prepare(`SELECT * FROM games WHERE status = 'live' AND room_url IS NOT NULL`).all() as unknown as GameRow[]).filter(
    (game) => !inChatVm(game),
  );
  await Promise.all(
    live.map(async (game) => {
      let connected = 0;
      try {
        const res = await fetch(`${game.room_url}/healthz`, { signal: AbortSignal.timeout(5000) });
        connected = Number(((await res.json()) as { connected?: number }).connected ?? 0);
      } catch {
        /* unreachable: treat as idle */
      }
      if (connected > 0) {
        db().prepare("UPDATE games SET last_active_at = ? WHERE id = ?").run(now, game.id);
        return;
      }
      const since = game.last_active_at ?? game.ready_at ?? game.started_at ?? game.created_at;
      if (now - since < config.gameIdleMs) return;
      console.log(`[games] ${game.id} idle for ${Math.round((now - since) / 60000)} min, shutting down`);
      db().prepare("UPDATE games SET status = 'expired', ended_at = ?, error = 'idle' WHERE id = ? AND status = 'live'").run(now, game.id);
      await destroyRoom(game.id);
    }),
  );
}

async function healthConnected(url: string | null): Promise<number> {
  if (!url) return 0;
  try {
    const res = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(5000) });
    return Number(((await res.json()) as { connected?: number }).connected ?? 0);
  } catch {
    return 0; // unreachable or no game running: nobody's playing
  }
}

/**
 * Chat VMs with nobody connected for GAME_IDLE_MS get paused (compute stops billing; the
 * game and its state are kept, and the link wakes it). Never while a game is being set up.
 */
export async function pauseIdleChatVms(now = Date.now()): Promise<void> {
  const running = db().prepare(`SELECT * FROM groups WHERE vm_state = 'running'`).all() as unknown as GroupRow[];
  await Promise.all(
    running.map(async (g) => {
      const busy = db().prepare(`SELECT 1 FROM games WHERE group_id = ? AND status IN ('designing','building')`).get(g.id);
      if (busy) {
        db().prepare("UPDATE groups SET vm_last_active_at = ? WHERE id = ?").run(now, g.id);
        return;
      }
      if ((await healthConnected(g.vm_url)) > 0) {
        db().prepare("UPDATE groups SET vm_last_active_at = ? WHERE id = ?").run(now, g.id);
        db().prepare("UPDATE games SET last_active_at = ? WHERE group_id = ? AND status = 'live'").run(now, g.id);
        return;
      }
      if (now - (g.vm_last_active_at ?? now) < config.gameIdleMs) return;
      try {
        await pauseChatVm(g.id);
      } catch (e) {
        console.error(`[games] couldn't pause VM for ${g.id}`, e);
      }
    }),
  );
}

// ---- credits ---------------------------------------------------------------------------------

/** "/credits": the balance and the chat's credits page. */
export async function creditsReply(chatId: string): Promise<void> {
  ensureCreditAccount(chatId);
  const b = balance(chatId);
  const vm = getGroup(chatId)?.vm_state;
  const status = vm === "paused" ? " Your games are asleep (they wake when you open a link)." : "";
  await sendTextAndLink(chatId, `💳 This chat has ${formatCredits(b)} of Game Night credit.${status} Anyone here can add more 👇`, creditsPageUrl(chatId));
}

/**
 * Every minute: charge each chat VM for its time, then act on balances. At zero the live
 * game ends and the VM pauses (saved games kept); after CREDIT_GRACE_DAYS at zero, or after
 * VM_INACTIVE_DELETE_DAYS with no games, the VM is deleted. One notice per stage.
 */
export async function settleCredits(now = Date.now()): Promise<void> {
  const chats = db().prepare(`SELECT * FROM groups WHERE vm_state IN ('running','paused')`).all() as unknown as GroupRow[];
  for (const c of chats) {
    meterVm(c.id, now);
    const g = getGroup(c.id)!;
    const notice = async (stage: "low" | "empty" | "deleted", text: string) => {
      if (g.credit_notice === stage || g.is_fake) return;
      db().prepare("UPDATE groups SET credit_notice = ? WHERE id = ?").run(stage, g.id);
      if (stage === "deleted") await sendText(g.id, text);
      else await sendTextAndLink(g.id, text, creditsPageUrl(g.id));
    };

    if (now - (g.vm_last_active_at ?? now) > config.pricing.inactiveDeleteDays * DAY_MS) {
      await deleteChatVm(g.id);
      continue;
    }
    if (g.credits > 0) {
      const low = centsToMc(config.pricing.freeCreditsCents) / 4;
      if (g.credits < low && !g.credit_notice) {
        await notice("low", `🪫 Heads up: this chat has ${formatCredits(g.credits)} of Game Night credit left. Anyone can top up 👇`);
      }
      continue;
    }
    if (!g.out_of_credit_at) {
      db().prepare("UPDATE groups SET out_of_credit_at = ? WHERE id = ?").run(now, g.id);
      db().prepare("UPDATE games SET status = 'expired', ended_at = ?, error = 'out of credit' WHERE group_id = ? AND status = 'live'").run(now, g.id);
      await stopChatGame(g.id);
      await pauseChatVm(g.id).catch((e) => console.error(`[games] pause on empty credit failed for ${g.id}`, e));
      await notice(
        "empty",
        `🪫 This chat is out of Game Night credit, so I've paused your games. Top up within ${config.pricing.graceDays} days to keep them 👇`,
      );
    } else if (now - g.out_of_credit_at > config.pricing.graceDays * DAY_MS) {
      await deleteChatVm(g.id);
      await notice("deleted", "🧹 Your saved games were cleared after the chat stayed out of credit. Top up any time with /credits, then /play for a fresh start!");
    }
  }
}
