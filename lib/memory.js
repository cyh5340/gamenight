// In-memory only. Never written to disk. Lost on restart, on purpose.
// Holds a short rolling window of recent lines per chat so the generator
// can riff on inside jokes. Senders are reduced to an anonymous label.

const MAX_LINES = 40;
const chats = new Map(); // chatId -> { lines: string[], senders: Map<handle,label>, lastDrop: number }

function chat(chatId) {
  if (!chats.has(chatId)) chats.set(chatId, { lines: [], senders: new Map(), lastDrop: 0 });
  return chats.get(chatId);
}

export function remember(chatId, senderHandle, text) {
  if (!text) return;
  const c = chat(chatId);
  if (!c.senders.has(senderHandle)) c.senders.set(senderHandle, `friend${c.senders.size + 1}`);
  // Strip anything that looks like a phone number or email before keeping it.
  const clean = text
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '[number]')
    .replace(/\S+@\S+\.\S+/g, '[email]')
    .slice(0, 280);
  c.lines.push(`${c.senders.get(senderHandle)}: ${clean}`);
  if (c.lines.length > MAX_LINES) c.lines.shift();
}

export function recentLines(chatId) {
  return chat(chatId).lines.slice();
}

export function activeChatIds() {
  return [...chats.keys()];
}

// Simple per-chat cooldown so a spammed "drop" doesn't burn API credits.
export function tryStartDrop(chatId, cooldownMs = 60_000) {
  const c = chat(chatId);
  if (Date.now() - c.lastDrop < cooldownMs) return false;
  c.lastDrop = Date.now();
  return true;
}
