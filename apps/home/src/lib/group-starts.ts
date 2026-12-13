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
  "Send /group followed by your friends' numbers, like:\n/group 555-123-4567, 555-987-6543\nI'll start a group with you and them (iPhone or Android), and you can /play there.";

/** Handles "/group <numbers>" sent in a 1:1 chat. */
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
  const max = config.groupStarts.maxInvites;
  if (others.length > max) {
    await sendText(dmChatId, `That's ${others.length} numbers; I can start a group with up to ${max} friends at a time.`);
    return;
  }
  const requester = memberHash(people.them);
  // Only groups that were actually created count (a failed attempt texts nobody).
  const today = (db().prepare("SELECT COUNT(*) n FROM group_starts WHERE requester = ? AND chat_id IS NOT NULL AND created_at > ?").get(requester, now - DAY_MS) as { n: number }).n;
  if (today >= config.groupStarts.perPersonPerDay) {
    await sendText(dmChatId, `You've started ${today} groups today, which is the daily max. Try again tomorrow, or use one of those groups!`);
    return;
  }

  const res = await createGroupChat(people.me, [people.them, ...others], groupWelcome(people.them));
  db().prepare("INSERT INTO group_starts (requester, chat_id, invited, created_at) VALUES (?, ?, ?, ?)").run(requester, res.ok ? res.chatId : null, others.length, now);
  if (!res.ok) {
    await sendText(
      dmChatId,
      res.reason === "opted_out"
        ? "One of those numbers has asked not to get texts from me, so I can't start that group. Try without them?"
        : res.reason === "not_allowed"
          ? `I can only add people who've texted me before (this number is still in test mode). Ask ${others.length === 1 ? "your friend" : "each friend"} to text "hi" to this number, then send /group again.`
          : res.reason === "rejected"
          ? "Linq wouldn't start that group. Double-check the numbers and try again?"
          : "Something went wrong starting the group. Try again in a minute?",
    );
    return;
  }
  // The welcome above was the group's first message, so it already has its intro.
  ensureGroup(res.chatId);
  db().prepare("UPDATE groups SET intro_sent = 1 WHERE id = ?").run(res.chatId);
  const skipped = invalid.length ? `\n(I skipped ${invalid.length} that didn't look like phone numbers.)` : "";
  await sendText(dmChatId, `✅ Started a group with you and ${others.length} friend${others.length === 1 ? "" : "s"}. Head over there and text /play!${skipped}`);
}
