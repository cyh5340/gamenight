// Chat credits. Every chat has a balance (millicents) and a ledger of every change.
// The chat's VM is metered while running and while paused; games are charged when they go
// live. At zero: no new games, the VM pauses, and after a grace period it's deleted.

import { config, newSecret } from "./config";
import { db, tx, type GroupRow } from "./db";

const MC_PER_CENT = 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type CreditKind = "grant" | "topup" | "vm_running" | "vm_paused" | "build" | "retheme" | "adjust";

export function centsToMc(cents: number): number {
  return Math.round(cents * MC_PER_CENT);
}

/** "$1.23" (rounded down to the cent, never shows a misleading balance). */
export function formatCredits(mc: number): string {
  const cents = Math.floor(mc / MC_PER_CENT);
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

function group(chatId: string): GroupRow {
  return db().prepare("SELECT * FROM groups WHERE id = ?").get(chatId) as unknown as GroupRow;
}

export function balance(chatId: string): number {
  return group(chatId)?.credits ?? 0;
}

/** Adds (positive) or spends (negative) credit and records why. Returns the new balance. */
export function applyCredit(chatId: string, kind: CreditKind, amountMc: number, detail: string | null = null, at = Date.now()): number {
  return tx(() => {
    db().prepare("INSERT INTO credit_events (group_id, at, kind, amount, detail) VALUES (?, ?, ?, ?, ?)").run(chatId, at, kind, amountMc, detail);
    db().prepare("UPDATE groups SET credits = credits + ? WHERE id = ?").run(amountMc, chatId);
    const after = balance(chatId);
    // Topping up above zero clears the out-of-credit clock and lets notices fire again.
    if (amountMc > 0 && after > 0) db().prepare("UPDATE groups SET out_of_credit_at = NULL, credit_notice = NULL WHERE id = ?").run(chatId);
    return after;
  });
}

/** New chats get starter credit once, and every chat gets an unguessable credits-page token. */
export function ensureCreditAccount(chatId: string, now = Date.now()): GroupRow {
  const g = group(chatId);
  if (!g.pay_token) db().prepare("UPDATE groups SET pay_token = ? WHERE id = ? AND pay_token IS NULL").run(newSecret(12), chatId);
  if (!g.credits_granted && config.pricing.freeCreditsCents > 0) {
    db().prepare("UPDATE groups SET credits_granted = 1 WHERE id = ?").run(chatId);
    applyCredit(chatId, "grant", centsToMc(config.pricing.freeCreditsCents), "starter credit", now);
  }
  return group(chatId);
}

/** Price of what a VM did between `from` and `to` (running or paused), in millicents. */
export function vmCostMc(state: GroupRow["vm_state"], from: number, to: number): number {
  const ms = Math.max(0, to - from);
  if (state === "running") return centsToMc((ms / HOUR_MS) * config.pricing.runningPerHourCents);
  if (state === "paused") return centsToMc((ms / DAY_MS) * config.pricing.pausedPerDayCents);
  return 0;
}

/**
 * Charge a chat for its VM's time since it was last metered, in its current state.
 * Call before every state change (pause/resume/delete) and periodically.
 */
export function meterVm(chatId: string, now = Date.now()): number {
  const g = group(chatId);
  if (!g || (g.vm_state !== "running" && g.vm_state !== "paused")) return 0;
  const from = g.vm_metered_at ?? now;
  const cost = vmCostMc(g.vm_state, from, now);
  db().prepare("UPDATE groups SET vm_metered_at = ? WHERE id = ?").run(now, chatId);
  // Skip dust so the ledger isn't one row per minute of fractions of a cent.
  if (cost >= 1) applyCredit(chatId, g.vm_state === "running" ? "vm_running" : "vm_paused", -cost, null, now);
  return cost;
}

export interface CreditCheck {
  canPlay: boolean;
  canBuildFresh: boolean;
  balanceMc: number;
}

/** Can this chat start a game now, and can it afford a fresh build? */
export function creditCheck(chatId: string): CreditCheck {
  const b = balance(chatId);
  return {
    canPlay: b >= centsToMc(config.pricing.rethemeCents),
    canBuildFresh: b >= centsToMc(config.pricing.freshBuildCents),
    balanceMc: b,
  };
}

export function creditsPageUrl(chatId: string): string {
  const token = ensureCreditAccount(chatId).pay_token;
  return `${config.publicUrl}/c/${token}`;
}

export function recentCreditEvents(chatId: string, limit = 20) {
  return db()
    .prepare("SELECT at, kind, amount, detail FROM credit_events WHERE group_id = ? ORDER BY id DESC LIMIT ?")
    .all(chatId, limit) as { at: number; kind: CreditKind; amount: number; detail: string | null }[];
}

export { DAY_MS };
