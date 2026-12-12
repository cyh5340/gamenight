// Dev-only fake group chat. Builds webhook payloads in Linq's documented 2026-02-03 format
// (docs: Webhook Events -> message.received / reaction.added), signs them the Standard
// Webhooks way (docs: Webhooks -> Verifying Webhook Signatures) and delivers them to our own
// webhook route, so the real adapter + verification code path runs end to end.

import { randomUUID } from "node:crypto";
import { Webhook } from "standardwebhooks";
import { config, FAKE_CHAT } from "../config";
import { db } from "../db";

export const FAKE_BOT_HANDLE = "+15550000000";

export interface FakeMember {
  id: string; // Linq handle id
  name: string;
  handle: string; // fake E.164 number (555 range)
}

export const FAKE_MEMBERS: FakeMember[] = [
  { id: "0b6f4a1e-1111-4c1a-9a00-000000000001", name: "Alice", handle: "+15555550101" },
  { id: "0b6f4a1e-2222-4c1a-9a00-000000000002", name: "Bob", handle: "+15555550102" },
  { id: "0b6f4a1e-3333-4c1a-9a00-000000000003", name: "Cara", handle: "+15555550103" },
  { id: "0b6f4a1e-4444-4c1a-9a00-000000000004", name: "Dev", handle: "+15555550104" },
];

export const FAKE_CHATS = [
  { id: "f4ce0000-0000-4000-8000-000000000001", name: "Fake Friends 🎄" },
  { id: "f4ce0000-0000-4000-8000-000000000002", name: "Roommates" },
];

export function assertFake(): void {
  if (!FAKE_CHAT) throw new Error("Fake chat is disabled (set FAKE_CHAT=1)");
}

function handleObj(m: { id: string; handle: string }, isMe = false) {
  return {
    handle: m.handle,
    id: m.id,
    is_me: isMe,
    joined_at: "2026-12-01T00:00:00.000Z",
    left_at: null,
    service: "iMessage",
    status: "active",
  };
}

const BOT = { id: "0b6f4a1e-0000-4c1a-9a00-0000000000b0", handle: FAKE_BOT_HANDLE };

function fakeOptOutKey(chatId: string) {
  return `fake-optout:${chatId}`;
}
export function fakeIsOptedOut(chatId: string): boolean {
  return !!db().prepare("SELECT 1 FROM chat_kv WHERE key = ?").get(fakeOptOutKey(chatId));
}
function setFakeOptOut(chatId: string, on: boolean) {
  if (on) db().prepare("INSERT OR REPLACE INTO chat_kv (key, value) VALUES (?, 'true')").run(fakeOptOutKey(chatId));
  else db().prepare("DELETE FROM chat_kv WHERE key = ?").run(fakeOptOutKey(chatId));
}

export function recordFakeOutbound(chatId: string, parts: unknown[]): { id: string; created_at: string } {
  const id = randomUUID();
  const created = new Date();
  db()
    .prepare("INSERT INTO fake_messages (id, chat_id, direction, sender, parts_json, created_at) VALUES (?, ?, 'outbound', 'Game Night', ?, ?)")
    .run(id, chatId, JSON.stringify(parts), created.getTime());
  return { id, created_at: created.toISOString() };
}

async function deliver(eventType: string, data: unknown): Promise<{ status: number; body: string }> {
  const envelope = {
    api_version: "v3",
    webhook_version: "2026-02-03",
    event_type: eventType,
    event_id: randomUUID(),
    created_at: new Date().toISOString(),
    trace_id: randomUUID().replace(/-/g, ""),
    partner_id: "fake-partner",
    data,
  };
  const body = JSON.stringify(envelope);
  const msgId = envelope.event_id;
  const now = new Date();
  const signature = new Webhook(config.linq.webhookSecret).sign(msgId, now, body);
  const res = await fetch(`${config.internalUrl}/api/webhooks/linq?version=2026-02-03`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": msgId,
      "webhook-timestamp": String(Math.floor(now.getTime() / 1000)),
      "webhook-signature": signature,
      "x-webhook-event": eventType,
    },
    body,
  });
  return { status: res.status, body: await res.text() };
}

const STOP_WORDS = new Set(["STOP", "UNSUBSCRIBE", "OPTOUT", "CANCEL", "END", "QUIT"]);

export async function fakeSend(chatId: string, member: FakeMember, text: string) {
  const id = randomUUID();
  const sentAt = new Date();
  db()
    .prepare("INSERT INTO fake_messages (id, chat_id, direction, sender, parts_json, created_at) VALUES (?, ?, 'inbound', ?, ?, ?)")
    .run(id, chatId, member.name, JSON.stringify([{ type: "text", value: text }]), sentAt.getTime());
  // Mimic Linq: exact keywords opt the sender out; any other message opts them back in.
  const isKeyword = STOP_WORDS.has(text.trim()) || /^opt[\s-]?out$/i.test(text.trim());
  setFakeOptOut(chatId, isKeyword);
  return deliver("message.received", {
    chat: {
      id: chatId,
      is_group: true,
      owner_handle: handleObj(BOT, true),
      health_status: {
        status: isKeyword ? "OPTED_OUT" : "HEALTHY",
        doc_url: "https://docs.linqapp.com/channel/imessage/guides/chats/chat-health",
        updated_at: sentAt.toISOString(),
      },
    },
    id,
    direction: "inbound",
    sender_handle: handleObj(member),
    parts: [{ type: "text", value: text }],
    effect: null,
    reply_to: null,
    sent_at: sentAt.toISOString(),
    delivered_at: null,
    read_at: null,
    service: "iMessage",
  });
}

export async function fakeReact(chatId: string, member: FakeMember, messageId: string, added: boolean) {
  const row = db().prepare("SELECT reactions_json FROM fake_messages WHERE id = ?").get(messageId) as { reactions_json: string } | undefined;
  if (row) {
    const set = new Set<string>(JSON.parse(row.reactions_json));
    if (added) set.add(member.name);
    else set.delete(member.name);
    db().prepare("UPDATE fake_messages SET reactions_json = ? WHERE id = ?").run(JSON.stringify([...set]), messageId);
  }
  return deliver(added ? "reaction.added" : "reaction.removed", {
    chat_id: chatId,
    message_id: messageId,
    part_index: 0,
    reaction_id: randomUUID(),
    reaction_type: "like",
    custom_emoji: null,
    is_from_me: false,
    from: member.handle,
    from_handle: handleObj(member),
    service: "iMessage",
    reacted_at: new Date().toISOString(),
    sticker: null,
  });
}

export function fakeTranscript(chatId: string) {
  const rows = db()
    .prepare("SELECT * FROM fake_messages WHERE chat_id = ? ORDER BY created_at, rowid")
    .all(chatId) as { id: string; direction: string; sender: string; parts_json: string; reactions_json: string; created_at: number }[];
  return rows.map((r) => ({
    id: r.id,
    direction: r.direction,
    sender: r.sender,
    parts: JSON.parse(r.parts_json) as { type: string; value: string }[],
    reactions: JSON.parse(r.reactions_json) as string[],
    createdAt: r.created_at,
  }));
}

export function fakeReset(chatId: string) {
  db().prepare("DELETE FROM fake_messages WHERE chat_id = ?").run(chatId);
  setFakeOptOut(chatId, false);
}

export function fakeChatInfo(chatId: string) {
  const chat = FAKE_CHATS.find((c) => c.id === chatId);
  return {
    id: chatId,
    display_name: chat?.name ?? "Fake chat",
    service: "iMessage",
    is_group: true,
    handles: [handleObj(BOT, true), ...FAKE_MEMBERS.map((m) => handleObj(m))],
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: new Date().toISOString(),
    health_status: { status: fakeIsOptedOut(chatId) ? "OPTED_OUT" : "HEALTHY", doc_url: "", updated_at: new Date().toISOString() },
  };
}
