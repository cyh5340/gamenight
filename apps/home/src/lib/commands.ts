// Turn a group message into a bot command. Slash commands always work; a few short natural
// phrases work too, but only short ones, so the bot never hijacks normal conversation.

import type { GameKind } from "@gamenight/shared";

export type Command =
  | { type: "play"; kind: GameKind; theme: string | null }
  | { type: "gamenight"; when: string }
  | { type: "scores" }
  | { type: "mute" }
  | { type: "unmute" }
  | { type: "cancel" }
  | { type: "help" }
  /** `keyword`: an exact carrier-style keyword (STOP etc.), which Linq itself also enforces. */
  | { type: "optout"; keyword: boolean };

// Linq treats these as opt-out keywords: whole message, exact and case-sensitive,
// except OPT OUT which matches in any casing, spaced, hyphenated or not.
const OPTOUT_KEYWORDS = new Set(["STOP", "UNSUBSCRIBE", "OPTOUT", "CANCEL", "END", "QUIT"]);
const OPT_OUT_ANY_CASE = /^opt[\s-]?out$/i;
const OPTOUT_PHRASES =
  /^(?:please\s+)?(?:stop|quit)\s+(?:messaging|texting|spamming|posting)(?:\s+(?:us|me|here))?\b|^(?:go away|shut up|leave)(?:,)?\s+(?:game ?night|bot)\b|^(?:remove|kick)\s+(?:the\s+)?(?:game ?night\s+)?bot\b/i;

const GAME_ALIASES: Record<string, GameKind> = {
  wsi: "who-said-it",
  "who-said-it": "who-said-it",
  whosaidit: "who-said-it",
  mlt: "most-likely-to",
  "most-likely-to": "most-likely-to",
  mostlikely: "most-likely-to",
  likely: "most-likely-to",
};

export function parseCommand(raw: string): Command | null {
  const text = raw.trim();
  if (!text) return null;

  if (OPTOUT_KEYWORDS.has(text) || OPT_OUT_ANY_CASE.test(text)) return { type: "optout", keyword: true };
  if (OPTOUT_PHRASES.test(text)) return { type: "optout", keyword: false };

  const slash = /^[/!]([a-z-]+)\b\s*(.*)$/is.exec(text);
  if (slash) {
    const name = slash[1]!.toLowerCase();
    const rest = slash[2]!.trim();
    switch (name) {
      case "play":
      case "start":
      case "game":
        return parsePlay(rest);
      case "gamenight":
      case "schedule":
        return rest ? { type: "gamenight", when: rest } : { type: "help" };
      case "scores":
      case "score":
      case "leaderboard":
        return { type: "scores" };
      case "mute":
        return { type: "mute" };
      case "unmute":
        return { type: "unmute" };
      case "cancel":
        return { type: "cancel" };
      case "help":
      case "gamenighthelp":
        return { type: "help" };
      default:
        return null;
    }
  }

  // Natural phrasing: short messages only.
  const lower = text.toLowerCase().replace(/[!.?]+$/g, "");
  if (lower.split(/\s+/).length > 7) return null;
  if (/^(?:let'?s|lets) play\b|^(?:start|play) a game$|^game time$/.test(lower)) return parsePlay("");
  const gn = /^game ?night (.+)$/.exec(lower);
  if (gn && /\d|tonight|tomorrow|mon|tue|wed|thu|fri|sat|sun/.test(gn[1]!)) return { type: "gamenight", when: gn[1]! };
  if (/^(?:show )?(?:the )?(?:scores|leaderboard|standings)$/.test(lower)) return { type: "scores" };
  return null;
}

function parsePlay(rest: string): Command {
  const [first, ...more] = rest.split(/\s+/);
  const alias = first ? GAME_ALIASES[first.toLowerCase()] : undefined;
  const themeText = (alias ? more.join(" ") : rest).trim();
  return { type: "play", kind: alias ?? "who-said-it", theme: themeText || null };
}

export const HELP_TEXT = [
  "🎄 Game Night commands:",
  "/play: start a game now (add a theme: /play worst gifts)",
  "/gamenight fri 9pm: schedule one, 👍 the message to RSVP",
  "/scores: season leaderboard",
  "/mute or /unmute: quiet-chat nudges",
  "Privacy: I never store your messages. Just counts and the names you type into games.",
].join("\n");
