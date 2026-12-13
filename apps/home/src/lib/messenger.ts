// Outbound messages to a group, via the official Linq SDK.
// Inbound goes through the Chat SDK adapter (see bot.ts); outbound goes through here so we can:
//  - send `link` parts, which must be the only part in their message (Linq docs: Rich Link Previews)
//  - keep the first outbound message in a chat link-free (Linq docs: Group Chats / Best Practices)
//  - catch error 2024 (recipient opted out) and stop messaging that group
//  - count outbound messages for metrics (counts only, never content)

import LinqAPIV3 from "@linqapp/sdk";
import { config, FAKE_CHAT } from "./config";
import { db, utcDay, type GroupRow } from "./db";

let client: LinqAPIV3 | null = null;
function linq(): LinqAPIV3 {
  client ??= new LinqAPIV3({ apiKey: config.linq.apiKey, baseURL: config.linq.baseURL });
  return client;
}

export const INTRO =
  "Hey! I'm Game Night 🎄 I run quick party games for this chat. /play starts one, /stop ends it, /new swaps it, /help for more.";

export type SendResult = { ok: true; messageId: string } | { ok: false; reason: "opted_out" | "error"; detail?: string };

/** Linq error code from an SDK APIError. Body is { success:false, error:{ code, ... } }. */
function linqErrorCode(e: unknown): number | undefined {
  const err = e as { status?: number; error?: { code?: number; error?: { code?: number } } };
  return err?.error?.error?.code ?? err?.error?.code;
}

function group(chatId: string): GroupRow | undefined {
  return db().prepare("SELECT * FROM groups WHERE id = ?").get(chatId) as GroupRow | undefined;
}

function countOutbound(chatId: string): void {
  db()
    .prepare("INSERT INTO message_counts (group_id, day, outbound) VALUES (?, ?, 1) ON CONFLICT(group_id, day) DO UPDATE SET outbound = outbound + 1")
    .run(chatId, utcDay(Date.now()));
}

async function send(
  chatId: string,
  parts: ({ type: "text"; value: string } | { type: "link"; value: string })[],
  opts: { overrideOptout?: boolean; idempotencyKey?: string } = {},
): Promise<SendResult> {
  try {
    const res = await linq().chats.messages.send(chatId, {
      message: { parts, ...(opts.idempotencyKey ? { idempotency_key: opts.idempotencyKey } : {}) },
      ...(opts.overrideOptout ? { override_optout: true } : {}),
    });
    countOutbound(chatId);
    return { ok: true, messageId: res.message.id };
  } catch (e) {
    if (linqErrorCode(e) === 2024) {
      // Someone in the chat asked us to stop. Honor it: no retries, no more proactive messages.
      db().prepare("UPDATE groups SET opted_out = 1 WHERE id = ?").run(chatId);
      return { ok: false, reason: "opted_out" };
    }
    console.error(`[messenger] send to ${chatId} failed`, e);
    return { ok: false, reason: "error", detail: (e as Error).message };
  }
}

/** Make sure the chat has seen a link-free hello before we send anything with a URL. */
async function ensureIntro(chatId: string): Promise<boolean> {
  const g = group(chatId);
  if (!g || g.intro_sent) return true;
  const res = await send(chatId, [{ type: "text", value: INTRO }]);
  if (res.ok) db().prepare("UPDATE groups SET intro_sent = 1 WHERE id = ?").run(chatId);
  return res.ok;
}

export async function sendText(chatId: string, text: string, opts?: { idempotencyKey?: string }): Promise<SendResult> {
  const g = group(chatId);
  if (g?.opted_out) return { ok: false, reason: "opted_out" };
  const res = await send(chatId, [{ type: "text", value: text }], opts);
  if (res.ok && g && !g.intro_sent) db().prepare("UPDATE groups SET intro_sent = 1 WHERE id = ?").run(chatId);
  return res;
}

/** Text, then the link on its own so iMessage renders a rich preview from our OG tags. */
export async function sendTextAndLink(chatId: string, text: string, url: string, key?: string): Promise<SendResult> {
  const g = group(chatId);
  if (g?.opted_out) return { ok: false, reason: "opted_out" };
  if (!(await ensureIntro(chatId))) return { ok: false, reason: "error", detail: "intro failed" };
  const first = await send(chatId, [{ type: "text", value: text }], { idempotencyKey: key && `${key}:t` });
  if (!first.ok) return first;
  return send(chatId, [{ type: "link", value: url }], { idempotencyKey: key && `${key}:l` });
}

/**
 * The single courtesy reply after an explicit opt-out keyword. Linq rejects every send to an
 * opted-out recipient unless override_optout is set on that one request (error 2024 docs).
 */
export async function sendOptOutConfirmation(chatId: string): Promise<void> {
  await send(
    chatId,
    [{ type: "text", value: "Got it, I'll stay quiet here. If you want games again, just type /play." }],
    { overrideOptout: true },
  );
}

/**
 * People in the chat, not counting the bot: active participants from Linq's chat record
 * (`handles`, minus `is_me`, minus anyone who left). 1:1 chats are 1. Null if Linq can't say.
 */
export async function chatHeadcount(chatId: string): Promise<number | null> {
  try {
    const chat = await linq().chats.retrieve(chatId);
    const people = chat.handles.filter((h) => !h.is_me && !h.left_at && (h.status ?? "active") === "active");
    return Math.max(1, people.length);
  } catch (e) {
    console.warn(`[messenger] couldn't read participants for ${chatId}`, (e as Error).message);
    return null;
  }
}

// ---- groups the bot starts (/group) ----------------------------------------------------------

/** The bot's own number and the other person's handle in a 1:1 chat (from Linq's chat record). */
export async function dmParticipants(chatId: string): Promise<{ me: string; them: string } | null> {
  try {
    const chat = (await linq().chats.retrieve(chatId)) as unknown as { is_group?: boolean; handles: { handle: string; is_me?: boolean }[] };
    if (chat.is_group) return null;
    const me = chat.handles.find((h) => h.is_me)?.handle;
    const them = chat.handles.find((h) => !h.is_me)?.handle;
    return me && them ? { me, them } : null;
  } catch (e) {
    console.warn("[messenger] couldn't read chat participants", (e as Error).message);
    return null;
  }
}

export type CreateGroupResult = { ok: true; chatId: string } | { ok: false; reason: "opted_out" | "not_allowed" | "rejected" | "error"; detail?: string };

/**
 * Start a group chat from our line (Linq: POST /v3/chats with several `to` handles). Linq picks
 * the service per person, so iPhone and Android friends end up in one group. The first message
 * of a new chat can't contain a link (error 1005), so `text` must be link-free. Never overrides
 * an opt-out: someone who texted STOP to our line can't be added.
 */
export async function createGroupChat(from: string, to: string[], text: string): Promise<CreateGroupResult> {
  if (FAKE_CHAT) return { ok: false, reason: "error", detail: "not available in the fake chat" };
  try {
    const res = await linq().chats.create({ from, to, message: { parts: [{ type: "text", value: text }] } });
    countOutbound(res.chat.id);
    return { ok: true, chatId: res.chat.id };
  } catch (e) {
    const code = linqErrorCode(e);
    if (code === 2024) return { ok: false, reason: "opted_out" };
    // 2008 "Recipient not allowed": on a sandbox line, people must text us first (Linq error reference).
    if (code === 2008) return { ok: false, reason: "not_allowed" };
    const status = (e as { status?: number }).status;
    console.warn(`[messenger] group create failed (status ${status}, code ${code})`);
    return { ok: false, reason: status && status >= 400 && status < 500 ? "rejected" : "error", detail: code ? String(code) : undefined };
  }
}
