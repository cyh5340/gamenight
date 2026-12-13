// /group: someone texts the bot 1:1 with friends' numbers and the bot starts the group chat.
// Needed because a group a person creates on their phone with mixed iPhone + Android members
// becomes an MMS group text, which doesn't reach our line; a group Linq creates mixes services
// (iMessage for iPhones, RCS/SMS for Android) in one chat.
//
// It texts people who never messaged us, so: link-free first message that says who started
// it and how to opt out, never override an opt-out, cap invites and starts per person per day.

import { config } from "./config";
import { db, memberHash } from "./db";
import { ensureGroup } from "./games";
import { createGroupChat, dmParticipants, sendText } from "./messenger";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Pulls phone numbers out of what was typed after /group and normalizes them to E.164.
 * "555-123-4567, (555) 987 6543 +44 7700 900123" -> ["+15551234567", "+15559876543", "+447700900123"].
 */
export function parsePhoneNumbers(raw: string, defaultCountry = config.groupStarts.defaultCountryCode): { numbers: string[]; invalid: string[] } {
  const numbers: string[] = [];
  const invalid: string[] = [];
  // Separate on commas, semicolons, newlines and "and"; within a piece, digits/spaces/()-. belong together.
  const pieces = raw.split(/[,;\n]|\band\b|&/i).flatMap((p) => p.match(/\+?[\d][\d\s().-]{5,}\d/g) ?? (p.trim() ? [p.trim()] : []));
  for (const piece of pieces) {
    const plus = piece.trim().startsWith("+");
    const digits = piece.replace(/\D/g, "");
    let e164: string | null = null;
    if (plus && digits.length >= 8 && digits.length <= 15) e164 = `+${digits}`;
    else if (!plus && defaultCountry === "1" && digits.length === 10) e164 = `+1${digits}`;
    else if (!plus && defaultCountry === "1" && digits.length === 11 && digits.startsWith("1")) e164 = `+${digits}`;
    if (e164 && !numbers.includes(e164)) numbers.push(e164);
    else if (!e164) invalid.push(piece.trim().slice(0, 30));
  }
  return { numbers, invalid };
}

const lastDigits = (n: string) => n.replace(/\D/g, "").slice(-4);

/** The first message in the new group. No links allowed (Linq error 1005); says who and how to stop. */
export function groupWelcome(requester: string): string {
  return [
    `👋 Hi all! The person at …${lastDigits(requester)} started this Game Night group.`,
    "I make quick party games you play together on your phones: iPhone or Android, nothing to install.",
    "Text /play here to start one (or /play with an idea, like /play pigeon heist). /help for more.",
    "Not into it? Reply STOP and I'll stay quiet.",
  ].join("\n");
}

export const GROUP_USAGE =
  "Send /group to get a code your friends text me to join, or /group followed by numbers of friends who've texted me before (like /group 555-123-4567, 555-987-6543).";

/** Handles "/group <numbers>" sent in a 1:1 chat (works for people who've texted the bot before). */
export async function startGroupFromDm(dmChatId: string, raw: string, now = Date.now()): Promise<void> {
  const { numbers, invalid } = parsePhoneNumbers(raw);
  if (numbers.length === 0) {
    await sendText(dmChatId, invalid.length ? `I couldn't read those as phone numbers 🤔\n${GROUP_USAGE}` : GROUP_USAGE);
    return;
  }
  const people = await dmParticipants(dmChatId);
  if (!people) {
    await sendText(dmChatId, "Hmm, I couldn't set that up right now. Try again in a minute?");
    return;
  }
  const others = numbers.filter((n) => n !== people.them && n !== people.me);
  if (others.length === 0) {
    await sendText(dmChatId, `Add at least one friend's number (not yours or mine).\n${GROUP_USAGE}`);
    return;
  }
  const chatId = await createGroupFor(dmChatId, people, others, now);
  if (chatId) {
    const skipped = invalid.length ? `\n(I skipped ${invalid.length} that didn't look like phone numbers.)` : "";
    await sendText(dmChatId, `✅ Started a group with you and ${others.length} friend${others.length === 1 ? "" : "s"}. Head over there and text /play!${skipped}`);
  }
}

/**
 * Creates the group (host + others) with the welcome message, within the limits. Tells the host
 * what went wrong if it couldn't. Returns the new chat id, or null.
 */
async function createGroupFor(hostDm: string, people: { me: string; them: string }, others: string[], now: number): Promise<string | null> {
  const max = config.groupStarts.maxInvites;
  if (others.length > max) {
    await sendText(hostDm, `That's ${others.length} people; I can start a group with up to ${max} friends at a time.`);
    return null;
  }
  const requester = memberHash(people.them);
  // Only groups that were actually created count (a failed attempt texts nobody).
  const today = (db().prepare("SELECT COUNT(*) n FROM group_starts WHERE requester = ? AND chat_id IS NOT NULL AND created_at > ?").get(requester, now - DAY_MS) as { n: number }).n;
  if (today >= config.groupStarts.perPersonPerDay) {
    await sendText(hostDm, `You've started ${today} groups today, which is the daily max. Try again tomorrow, or use one of those groups!`);
    return null;
  }
  const res = await createGroupChat(people.me, [people.them, ...others], groupWelcome(people.them));
  db().prepare("INSERT INTO group_starts (requester, chat_id, invited, created_at) VALUES (?, ?, ?, ?)").run(requester, res.ok ? res.chatId : null, others.length, now);
  if (!res.ok) {
    await sendText(
      hostDm,
      res.reason === "opted_out"
        ? "One of those numbers has asked not to get texts from me, so I can't start that group. Try without them?"
        : res.reason === "not_allowed"
          ? `I can only add people who've texted me before (this number is still in test mode). Easiest: send /group (no numbers) to get a code, and have friends text "join" plus the code to me.`
          : res.reason === "rejected"
            ? "Linq wouldn't start that group. Double-check the numbers and try again?"
            : "Something went wrong starting the group. Try again in a minute?",
    );
    return null;
  }
  // The welcome was the group's first message, so it already has its intro.
  ensureGroup(res.chatId);
  db().prepare("UPDATE groups SET intro_sent = 1 WHERE id = ?").run(res.chatId);
  return res.chatId;
}

// ---- group codes: friends opt in by texting "join CODE" -------------------------------------

const PARTY_MS = 2 * 60 * 60 * 1000;
const CODE_WORDS = ["TACO", "LLAMA", "PANDA", "MANGO", "PIXEL", "DISCO", "NINJA", "OTTER", "KOALA", "BAGEL", "COMET", "ROBOT", "WAFFLE", "PICKLE", "GECKO", "NOODLE", "PRETZEL", "BANJO", "YETI", "SQUID"];

interface PartyRow {
  code: string;
  host_chat_id: string;
  created_at: number;
  expires_at: number;
  group_chat_id: string | null;
}

function party(code: string, now: number): PartyRow | undefined {
  return db().prepare("SELECT * FROM parties WHERE code = ? AND expires_at > ? AND group_chat_id IS NULL").get(code.toUpperCase(), now) as PartyRow | undefined;
}

function hostParty(hostChatId: string, now: number): PartyRow | undefined {
  return db().prepare("SELECT * FROM parties WHERE host_chat_id = ? AND expires_at > ? AND group_chat_id IS NULL ORDER BY created_at DESC").get(hostChatId, now) as PartyRow | undefined;
}

const members = (code: string) => db().prepare("SELECT dm_chat_id FROM party_members WHERE code = ? ORDER BY joined_at").all(code) as { dm_chat_id: string }[];

/** "taco42", "join TACO42", "/join taco 42" -> "TACO42" (null if it doesn't look like a code). */
export function normalizeCode(text: string): string | null {
  const m = /^\s*(?:\/?join\s+)?([a-z]{3,8})\s?(\d{2})\s*[.!]?\s*$/i.exec(text);
  return m ? `${m[1]!.toUpperCase()}${m[2]}` : null;
}

/** Is this an active group code? (A bare "taco42" from someone counts as joining.) */
export function isActiveCode(code: string, now = Date.now()): boolean {
  return !!party(code, now);
}

function formatNumber(e164: string): string {
  const d = e164.replace(/\D/g, "");
  return d.length === 11 && d.startsWith("1") ? `(${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}` : e164;
}

/** "/group" with no numbers: give the host a code to share. */
export async function openParty(hostDm: string, now = Date.now()): Promise<void> {
  const people = await dmParticipants(hostDm);
  const existing = hostParty(hostDm, now);
  let code = existing?.code;
  if (!code) {
    for (let i = 0; i < 20 && !code; i++) {
      const candidate = `${CODE_WORDS[Math.floor(Math.random() * CODE_WORDS.length)]}${String(10 + Math.floor(Math.random() * 90))}`;
      if (!db().prepare("SELECT 1 FROM parties WHERE code = ? AND expires_at > ?").get(candidate, now)) code = candidate;
    }
    if (!code) {
      await sendText(hostDm, "Hmm, I couldn't make a code right now. Try again in a minute?");
      return;
    }
    db().prepare("INSERT OR REPLACE INTO parties (code, host_chat_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(code, hostDm, now, now + PARTY_MS);
  }
  const joined = members(code).length;
  const number = people ? formatNumber(people.me) : "this number";
  await sendText(
    hostDm,
    [
      `🎟️ Your group code is ${code}.`,
      `Tell your friends (iPhone or Android) to text "join ${code}" to ${number}.`,
      joined ? `${joined} joined so far. ` : "",
      `When everyone's in, text /group go and I'll start the group. (/group cancel to drop it; the code lasts 2 hours.)`,
    ].join("\n").replace("\n\n", "\n"),
  );
}

/** Someone texts "join CODE": they opt in to the host's group. */
export async function joinParty(dmChatId: string, rawCode: string, now = Date.now()): Promise<void> {
  const code = normalizeCode(rawCode) ?? rawCode.trim().toUpperCase();
  const p = party(code, now);
  if (!p) {
    await sendText(dmChatId, `I don't have an active group with the code ${code.slice(0, 12)}. Check the code with whoever invited you? (Codes last 2 hours.)`);
    return;
  }
  if (p.host_chat_id === dmChatId) {
    await sendText(dmChatId, `That's your own code 🙂 Share it with friends, then text /group go.`);
    return;
  }
  const already = db().prepare("SELECT 1 FROM party_members WHERE code = ? AND dm_chat_id = ?").get(p.code, dmChatId);
  if (!already) {
    if (members(p.code).length >= config.groupStarts.maxInvites) {
      await sendText(dmChatId, "That group is full, sorry! Ask your friend to start another one.");
      return;
    }
    db().prepare("INSERT INTO party_members (code, dm_chat_id, joined_at) VALUES (?, ?, ?)").run(p.code, dmChatId, now);
  }
  await sendText(dmChatId, "🙌 You're in! I'll text you the group as soon as your friend starts it.");
  if (!already) {
    const joiner = await dmParticipants(dmChatId);
    const n = members(p.code).length;
    await sendText(p.host_chat_id, `${joiner ? `…${lastDigits(joiner.them)}` : "Someone"} joined ${p.code} (${n} friend${n === 1 ? "" : "s"} in). Text /group go when everyone's here.`);
  }
}

/** "/group go": create the group with the host and everyone who joined. */
export async function goParty(hostDm: string, now = Date.now()): Promise<void> {
  const p = hostParty(hostDm, now);
  if (!p) {
    await sendText(hostDm, "You don't have a group code going. Send /group to get one.");
    return;
  }
  const joined = members(p.code);
  if (joined.length === 0) {
    await sendText(hostDm, `Nobody has joined ${p.code} yet. Friends text "join ${p.code}" to this number.`);
    return;
  }
  const host = await dmParticipants(hostDm);
  const others = (await Promise.all(joined.map((m) => dmParticipants(m.dm_chat_id)))).flatMap((x) => (x ? [x.them] : []));
  if (!host || others.length === 0) {
    await sendText(hostDm, "Hmm, I couldn't set that up right now. Try again in a minute?");
    return;
  }
  const chatId = await createGroupFor(hostDm, host, [...new Set(others)].filter((n) => n !== host.them), now);
  if (!chatId) return;
  db().prepare("UPDATE parties SET group_chat_id = ? WHERE code = ?").run(chatId, p.code);
  await sendText(hostDm, `✅ Started your group with ${others.length} friend${others.length === 1 ? "" : "s"}. Head over there and text /play!`);
}

export async function cancelParty(hostDm: string, now = Date.now()): Promise<void> {
  const p = hostParty(hostDm, now);
  if (p) db().prepare("UPDATE parties SET expires_at = ? WHERE code = ?").run(now, p.code);
  await sendText(hostDm, p ? `Dropped ${p.code}. /group for a new code any time.` : "No group code to cancel. /group to get one.");
}
