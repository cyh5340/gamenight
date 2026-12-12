// Linq Partner API v3 client + webhook helpers.
// Source: docs.linqapp.com (read 2026-12-12). Re-check the OpenAPI spec before changing:
// https://cdn.linqapp.com/openapi/linq-api-v3.yaml
import crypto from 'node:crypto';

const BASE = 'https://api.linqapp.com/api/partner/v3';

async function linq(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.LINQ_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Linq ${method} ${path} -> ${res.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

// POST /v3/chats/{chatId}/messages  body: {"message":{"parts":[{"type":"text","value":"..."}]}}
export function sendText(chatId, value) {
  return linq('POST', `/chats/${encodeURIComponent(chatId)}/messages`, {
    message: { parts: [{ type: 'text', value }] },
  });
}

// A "link" part renders a rich preview but MUST be the only part in its message.
export function sendLink(chatId, url) {
  return linq('POST', `/chats/${encodeURIComponent(chatId)}/messages`, {
    message: { parts: [{ type: 'link', value: url }] },
  });
}

// Standard Webhooks scheme:
//   signed content = `${webhook-id}.${webhook-timestamp}.${rawBody}`
//   key = base64-decode(secret without "whsec_"), HMAC-SHA256, base64 output
//   header webhook-signature = "v1,<b64>" (possibly several, space separated)
export function verifyWebhook(rawBody, headers, secret = process.env.LINQ_WEBHOOK_SECRET) {
  const id = headers['webhook-id'];
  const ts = headers['webhook-timestamp'];
  const sigHeader = headers['webhook-signature'];
  if (!secret || !id || !ts || !sigHeader) return false;

  const age = Math.abs(Date.now() / 1000 - Number(ts));
  if (!Number.isFinite(age) || age > 5 * 60) return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto
    .createHmac('sha256', key)
    .update(`${id}.${ts}.`)
    .update(rawBody)
    .digest();

  return sigHeader.split(' ').some((part) => {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) return false;
    const got = Buffer.from(sig, 'base64');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
}

// Normalize message.received across webhook versions.
// Returns null for anything we should ignore (outbound, our own messages, non-messages).
export function parseInbound(payload) {
  if (payload?.event_type !== 'message.received') return null;
  const d = payload.data ?? {};

  // 2026-02-03
  if (d.chat?.id) {
    if (d.direction && d.direction !== 'inbound') return null;
    if (d.sender_handle?.is_me) return null;
    return {
      eventId: payload.event_id,
      chatId: d.chat.id,
      isGroup: !!d.chat.is_group,
      sender: d.sender_handle?.handle,
      text: textFrom(d.parts),
    };
  }

  // 2025-01-01 (legacy)
  if (d.chat_id) {
    if (d.is_from_me) return null;
    return {
      eventId: payload.event_id,
      chatId: d.chat_id,
      isGroup: !!d.is_group,
      sender: d.from,
      text: textFrom(d.message?.parts),
    };
  }
  return null;
}

function textFrom(parts = []) {
  return parts
    .filter((p) => p.type === 'text' && p.value)
    .map((p) => p.value)
    .join(' ')
    .trim();
}
