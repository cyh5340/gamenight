// Turn a group message into a bot command. Slash commands always work; a few short natural
// phrases work too, but only short ones, so the bot never hijacks normal conversation.

export type Command =
  /** Every /play generates a fresh game; `idea` is whatever they typed after it. */
  | { type: "play"; idea: string | null }
  /** End the current game (and its sandbox) without starting another. */
  | { type: "stop" }
  /** End the current game, then start a fresh one. */
  | { type: "new"; idea: string | null }
  | { type: "gamenight"; when: string }
  | { type: "scores" }
  | { type: "mute" }
  | { type: "unmute" }
  | { type: "cancel" }
  | { type: "help" }
  | { type: "credits" }
  /** This chat's saved games (/games), replay one by number, or remove one. */
  | { type: "games" }
  | { type: "pick"; n: number }
  | { type: "forget"; n: number | null }
  /** 1:1 only: start a group with these numbers (raw text after /group). */
  | { type: "group"; raw: string }
  /** 1:1 only: join someone's group code. */
  | { type: "join"; code: string }
  /** `keyword`: an exact carrier-style keyword (STOP etc.), which Linq itself also enforces. */
  | { type: "optout"; keyword: boolean };

// Linq treats these as opt-out keywords: whole message, exact and case-sensitive,
// except OPT OUT which matches in any casing, spaced, hyphenated or not.
const OPTOUT_KEYWORDS = new Set(["STOP", "UNSUBSCRIBE", "OPTOUT", "CANCEL", "END", "QUIT"]);
const OPT_OUT_ANY_CASE = /^opt[\s-]?out$/i;
const OPTOUT_PHRASES =
  /^(?:please\s+)?(?:stop|quit)\s+(?:messaging|texting|spamming|posting)(?:\s+(?:us|me|here))?\b|^(?:go away|shut up|leave)(?:,)?\s+(?:game ?night|bot)\b|^(?:remove|kick)\s+(?:the\s+)?(?:game ?night\s+)?bot\b/i;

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
      case "stop":
      case "end":
        return { type: "stop" };
      case "new":
      case "restart":
      case "newgame":
        return { type: "new", idea: rest.trim().slice(0, 300) || null };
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
      case "games":
      case "list":
      case "saved":
      case "mygames":
        return { type: "games" };
      case "replay":
        return /^#?\d{1,3}$/.test(rest) ? { type: "pick", n: Number(rest.replace("#", "")) } : { type: "games" };
      case "forget":
      case "delete":
      case "remove": {
        const n = /^#?(\d{1,3})$/.exec(rest);
        return { type: "forget", n: n ? Number(n[1]) : null };
      }
      case "group":
      case "newgroup":
      case "invite":
        return { type: "group", raw: rest };
      case "join":
        return { type: "join", code: rest };
      case "credits":
      case "credit":
      case "balance":
      case "topup":
        return { type: "credits" };
      default:
        return null;
    }
  }

  // Natural phrasing: short messages only.
  const lower = text.toLowerCase().replace(/[!.?]+$/g, "");
  if (lower.split(/\s+/).length > 7) return null;
  if (/^(?:let'?s|lets) play\b|^(?:start|play) a game$|^game time$/.test(lower)) return parsePlay("");
  if (/^(?:stop|end|kill|cancel) (?:the |this )?game$/.test(lower)) return { type: "stop" };
  if (/^(?:new|another|different) game$/.test(lower)) return { type: "new", idea: null };
  const gn = /^game ?night (.+)$/.exec(lower);
  if (gn && /\d|tonight|tomorrow|mon|tue|wed|thu|fri|sat|sun/.test(gn[1]!)) return { type: "gamenight", when: gn[1]! };
  if (/^(?:show )?(?:the )?(?:scores|leaderboard|standings)$/.test(lower)) return { type: "scores" };
  if (/^(?:help|commands|menu|what can you do|how does this work)$/.test(lower)) return { type: "help" };
  if (/^(?:credits?|balance|top ?up)$/.test(lower)) return { type: "credits" };
  if (/^(?:(?:show |list )?(?:my |our |the |saved )?games|(?:game )?list|what games do (?:we|i) have)$/.test(lower)) return { type: "games" };
  return null;
}

function parsePlay(rest: string): Command {
  // "/play 2" replays saved game #2.
  const n = /^#?(\d{1,3})$/.exec(rest.trim());
  if (n) return { type: "pick", n: Number(n[1]) };
  return { type: "play", idea: rest.trim().slice(0, 300) || null };
}

/** "2" or "#2": a pick from the /games list (only meaningful right after it was shown). */
export function parseBareNumber(raw: string): number | null {
  const m = /^\s*#?(\d{1,3})\s*[.!]?\s*$/.exec(raw);
  return m ? Number(m[1]) : null;
}

export const HELP_TEXT = [
  "🎄 Game Night commands:",
  "/play: I invent and build a fresh game for you (or steer it: /play bluffing game about our ski trip)",
  "/stop: end the current game · /new: end it and build a different one",
  "/games: this chat's saved games; reply with a number (or /play 2) to play one again",
  "/group: text me 1:1 for a code; friends text \"join\" + the code to me, then /group go starts a group with everyone (iPhone or Android)",
  "/gamenight fri 9pm: schedule one, 👍 the message to RSVP",
  "/scores: season leaderboard",
  "/credits: this chat's balance; anyone here can top up",
  "/mute or /unmute: quiet-chat nudges",
  "Privacy: I never store your messages. Just counts and the names you type into games.",
].join("\n");
