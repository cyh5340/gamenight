// Chat copy. Every bot message is short: iMessage groups are not the place for essays.

import type { GameSummary } from "./types";

const ROASTS = [
  (n: string) => `${n}, the group has noticed. Practice before next week.`,
  (n: string) => `${n} came, saw, and got absolutely read.`,
  (n: string) => `Thoughts and prayers for ${n}'s scoreline.`,
  (n: string) => `${n}: participation trophy is in the mail. 📬`,
  (n: string) => `${n} is now legally required to host next time.`,
];

function pick<T>(items: readonly T[], key: string): T {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) | 0;
  return items[Math.abs(h) % items.length]!;
}

/** 3–5 line results post for the group chat (the link goes in a separate message). */
export function formatResults(s: GameSummary): string {
  const lines: string[] = [];
  const winner = s.awards.find((a) => a.key === "winner");
  lines.push(
    winner ? `🏆 ${winner.name} wins ${s.title} with ${winner.detail}!` : `🎄 ${s.title} is a wrap!`,
  );
  if (s.bestLine) lines.push(`😂 Best line: "${s.bestLine.text}" (${s.bestLine.author})`);
  const mysterious = s.awards.find((a) => a.key === "mysterious");
  if (mysterious) lines.push(`🕵️ Most mysterious: ${mysterious.name}`);
  const last = s.standings[s.standings.length - 1];
  if (last && s.standings.length >= 3 && last.rank > 1) {
    lines.push(pick(ROASTS, `${last.name}:${s.endedAt ?? 0}`)(last.name));
  }
  return lines.slice(0, 5).join("\n");
}
