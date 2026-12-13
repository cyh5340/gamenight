// Linq agent: lives on the chat side. Decides what game this group should get and writes
// the build prompt for the Luxor agent, within the Luxor sandbox's limits. Uses the OpenAI
// Responses API with a strict JSON schema (structured output).
//
// Every built game is visual and interactive: a game that is only text could be played right
// in the chat, so there is no point building and hosting it.
//
// Privacy: it never sees chat history. Its only inputs are what someone typed after /play,
// how many people are in the chat, and titles of this group's recent games.

import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { SANDBOX_LIMITS } from "./contract";
import { FONTS, type ArtQuery } from "../assets";

export const GameSpecSchema = z.object({
  style: z
    .enum(["arcade", "party"])
    .describe("arcade = canvas action mini-game everyone plays at once with a live leaderboard; party = round-based visual game (draw-and-guess with tap choices, memory, spot-it, reaction duels)"),
  playerCount: z
    .number()
    .int()
    .describe("How many people this game is designed for: the number the request asks for, otherwise the chat headcount. 1 = solo."),
  title: z.string().describe("Catchy game name, max 40 characters"),
  tagline: z.string().describe("One playful sentence for the group chat teaser, max 120 characters, no links"),
  theme: z.string().nullable().describe("Short theme/topic shown in the game, or null"),
  buildPrompt: z
    .string()
    .describe(
      "Complete game design for the coding agent: premise, player count, phases and screens, exactly what players tap/drag/draw, what is drawn on the canvas, scoring, timers, end-of-game awards, and tone. Concrete enough to build without asking questions.",
    ),
  estMinutes: z.number().int().describe("Expected play time in minutes, 5-20"),
  mechanic: z.string().describe("One line: what players physically do and how they win (used to find this game again later)"),
});
export type GameSpec = z.infer<typeof GameSpecSchema>;

export interface DesignInput {
  /** What the person typed after /play (may be empty). */
  idea: string | null;
  /** People in the chat, not counting the bot (1 for a 1:1 chat). */
  headcount: number;
  /** Titles of this group's last few games, newest first. */
  recentTitles: string[];
  /** Local time description, e.g. "Friday 9:12 PM". */
  localTime: string;
}

const SYSTEM = `You are the game designer for Game Night, a bot that lives in iMessage chats. When someone types /play, you decide which game they should play right now and write the brief for a coding agent that builds it from scratch in a few minutes, as a web game opened from a link.

Every game must be VISUAL and INTERACTIVE: something you play by tapping, dragging, swiping or drawing on a <canvas>, with things moving on screen. Never a text game: no typing answers, no reading paragraphs, no trivia/word/quiz/voting-on-sentences games. (Text games are played directly in the chat, not built.) Typing is allowed only for a display name or, rarely, a single word.

Pick one of two styles:
- ARCADE: a touch-first canvas action mini-game (dodge, catch, tap, aim, stack, swipe, steer...) drawn with shapes and emoji. With several players, everyone plays at the same time on their own phone and a live shared leaderboard shows everyone's progress. Rounds of 20-60 seconds, 3-5 rounds with escalating difficulty or a twist, then results with playful awards.
- PARTY: a round-based visual game where players affect each other: draw-and-guess where guessers tap one of several options, memory or spot-the-difference races, reaction-time duels, pixel-reveal guessing, "tap when it matches", a shared canvas puzzle. Show everyone's actions as they happen, then a reveal and scores each round.

Who's playing:
- The request says how many people are in the chat (not counting the bot). Design for exactly that many players unless the request asks for a specific number (e.g. "for 4 people") - then use that. Put the number in playerCount.
- playerCount 1 means SOLO (a 1:1 text with the bot): no lobby wait, no "waiting for players", the player taps Start and plays. Use levels, targets, a timer or a personal best instead of opponents, and still end with a score and a fun rating. Usually ARCADE.
- For 2+ players, the game starts when the host taps Start, and it must work with exactly that many players. If extra people open the link it should still work for them.

How to choose a style:
- A noun or odd idea ("pigeon", "haunted toaster", "snowball fight") or anything you'd play with your thumbs -> usually ARCADE.
- Something about the group interacting, guessing each other, or drawing -> PARTY.
- No request: alternate with the group's recent games so it stays fresh; vary the mechanic, not just the theme.

Always: friendly and inclusive, ridiculous and themed, the results give the chat something to talk about, and content comes from the game itself, never from chat history.

It must fit these platform limits (the game runs in a Luxor sandbox):
${SANDBOX_LIMITS}

If the request asks for something outside the limits (e.g. a shared-world shooter, voice, pulling in web content), keep its spirit and turn it into something that fits (a shooter becomes an ARCADE target-practice race with a live leaderboard). Write the buildPrompt for an expert engineer: specific rules and numbers, not vibes.`;

let client: OpenAI | null = null;

/** OpenAI by default; LLM_BASE_URL points it at any OpenAI-compatible endpoint (e.g. Nebius). */
const MODEL = process.env.LLM_MODEL || "gpt-5.5";

export async function designGame(input: DesignInput): Promise<GameSpec & { tokens?: number }> {
  const apiKey = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) return devSpec(input);
  // A hung request must never leave a game stuck in "designing".
  client ??= new OpenAI({ apiKey, baseURL: process.env.LLM_BASE_URL || undefined, timeout: 120_000, maxRetries: 1 });

  const request = [
    `Request: ${input.idea ? `"${input.idea}"` : "(no idea given: surprise them)"}`,
    `People in this chat (not counting the bot): ${input.headcount}${input.headcount === 1 ? " (a 1:1 chat, so a SOLO game unless the request names a player count)" : ""}`,
    `Recent games: ${input.recentTitles.length ? input.recentTitles.join("; ") : "none yet"}`,
    `Local time: ${input.localTime}`,
  ].join("\n");

  const response = await client.responses.parse({
    model: MODEL,
    instructions: SYSTEM,
    input: request,
    text: { format: zodTextFormat(GameSpecSchema, "game_spec") },
  });
  const spec = response.output_parsed;
  if (!spec) throw new Error(`No game design returned (status=${response.status})`);
  return {
    ...spec,
    tokens: response.usage?.total_tokens,
    playerCount: Math.min(16, Math.max(1, spec.playerCount)),
    title: spec.title.slice(0, 40),
    tagline: spec.tagline.slice(0, 120),
  };
}

/** No API key (local dev / fake chat): a canned spec so the whole flow still runs. */
function devSpec(input: DesignInput): GameSpec {
  return {
    style: "party",
    playerCount: Math.max(1, input.headcount),
    mechanic: "Write anonymous lines, then guess who wrote each one",
    title: "Who Said It?",
    tagline: "Write anonymous hot takes, then guess who wrote what.",
    theme: input.idea || "Holiday hot take",
    buildPrompt: "(dev mode: no OPENAI_API_KEY, so the local builder serves the built-in Who Said It? game)",
    estMinutes: 10,
  };
}

// ---- library: reuse a saved game, re-themed for this person ----------------------------

export interface CatalogEntry {
  id: string;
  title: string;
  style: string;
  mechanic: string;
  minPlayers: number;
  maxPlayers: number;
}

export const PlanSchema = GameSpecSchema.extend({
  mode: z.enum(["reuse", "build"]).describe("reuse = re-theme a saved game from the library; build = write a new game"),
  templateId: z.string().nullable().describe("For reuse: the library id. Otherwise null."),
  searchQuery: z
    .string()
    .describe('For build: 2-5 keywords to find an open-source browser game with this mechanic on GitHub (e.g. "snake", "tetris blocks", "pong paddle", "tower defense"): the mechanic, not the theme. For reuse: "".'),
});
export type Plan = z.infer<typeof PlanSchema> & { tokens?: number };

const PLAN_RULES = `You also have a LIBRARY of games that already work and look polished. Re-theming one is instant and nearly free: it gets its own title, colors, characters (emoji), all its wording and its tuning (speed, difficulty, rounds), so it feels like the person made it. Building a new game takes several minutes and costs much more. So:
- Strongly prefer mode "reuse". Pick the library game whose MECHANIC is closest to what the request is really about, even loosely: "basketball" -> a flick/aim game; "zombies" -> dodge or tap-targets; "cooking" -> catch; "ninja" -> slice; "jump" -> flap; "build a tower/cake" -> stack; "quick draw / western" -> reaction; "guess my drawing / pictionary" -> draw-and-guess. The theme can be anything. Put the new title/tagline/theme you'd give it in those fields; buildPrompt and searchQuery can be "".
- The player count must fit the game's range (e.g. a game for 2+ players can't be picked for a 1:1 chat).
- mode "build" only when NOTHING in the library is even close: the request needs a mechanic none of them has (e.g. snake, tetris, a maze, a word-free puzzle like 2048, a racing line game), or explicitly asks for a brand-new kind of game. Then fill every field as a full design, plus searchQuery: we look for an open-source game with that mechanic to adapt.
- If building isn't allowed right now, you must pick the closest library game.`;

export async function planGame(input: DesignInput & { catalog: CatalogEntry[]; buildAllowed: boolean }): Promise<Plan> {
  const apiKey = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey || input.catalog.length === 0) {
    if (!input.buildAllowed) throw new Error("No library games and building isn't allowed");
    const spec = await designGame(input);
    return { ...spec, mode: "build", templateId: null, searchQuery: spec.mechanic };
  }
  client ??= new OpenAI({ apiKey, baseURL: process.env.LLM_BASE_URL || undefined, timeout: 120_000, maxRetries: 1 });
  const catalog = input.catalog
    .map((t) => `- ${t.id} | ${t.style} | ${t.minPlayers}-${t.maxPlayers} players | ${t.mechanic} (built as "${t.title}")`)
    .join("\n");
  const request = [
    `Request: ${input.idea ? `"${input.idea}"` : "(no idea given: surprise them)"}`,
    `People in this chat (not counting the bot): ${input.headcount}${input.headcount === 1 ? " (a 1:1 chat, so a SOLO game unless the request names a player count)" : ""}`,
    `Recent games here: ${input.recentTitles.length ? input.recentTitles.join("; ") : "none yet"}`,
    `Local time: ${input.localTime}`,
    `Building a new game is ${input.buildAllowed ? "allowed" : "NOT allowed right now (limits reached)"}.`,
    `Library:\n${catalog}`,
  ].join("\n");
  const response = await client.responses.parse({
    model: MODEL,
    instructions: `${SYSTEM}\n\n${PLAN_RULES}`,
    input: request,
    text: { format: zodTextFormat(PlanSchema, "game_plan") },
  });
  const plan = response.output_parsed;
  if (!plan) throw new Error(`No plan returned (status=${response.status})`);
  const known = plan.templateId && input.catalog.some((t) => t.id === plan.templateId);
  const mode = plan.mode === "reuse" && known ? "reuse" : input.buildAllowed ? "build" : "reuse";
  if (mode === "reuse" && !known) throw new Error("Planner picked no valid library game while building wasn't allowed");
  return {
    ...plan,
    mode,
    templateId: mode === "reuse" ? plan.templateId : null,
    tokens: response.usage?.total_tokens,
    playerCount: Math.min(16, Math.max(1, plan.playerCount)),
    title: plan.title.slice(0, 40),
    tagline: plan.tagline.slice(0, 120),
  };
}

const ConfigSchema = z.object({
  configJson: z.string().describe("The complete new game.config.json as a JSON string"),
  artQueries: z
    .array(z.object({ emoji: z.string(), keywords: z.array(z.string()) }))
    .describe("For every emoji in the new cast: 1-3 short English search words for an icon of it, most specific first (e.g. pigeon -> [\"pigeon\", \"dove\", \"bird\"])"),
});

/** Write a re-themed config for a saved game: same keys and types, everything else theirs. */
export async function customizeConfig(input: {
  defaultConfig: string;
  plan: Pick<Plan, "title" | "tagline" | "theme" | "playerCount">;
  idea: string | null;
}): Promise<{ configJson: string; artQueries: ArtQuery[]; tokens?: number }> {
  client ??= new OpenAI({
    apiKey: process.env.LLM_API_KEY || process.env.OPENAI_API_KEY,
    baseURL: process.env.LLM_BASE_URL || undefined,
    timeout: 120_000,
    maxRetries: 1,
  });
  const response = await client.responses.parse({
    model: MODEL,
    instructions: `You re-theme a saved party game for someone, so it feels like they made it. You get the game's current game.config.json ("_describe" explains each key). Return a complete new config with EXACTLY the same keys and value types:
- title and tagline: the ones given.
- palette: new colors that fit the theme (keep text readable on the background, in light and dark).
- cast: new emoji for every character/object that fit the theme (one emoji per value, same keys).
- copy: rewrite every piece of on-screen text in the theme's voice: playful, short, same meaning and roughly the same length (buttons stay 1-3 words). Keep any {placeholders} exactly.
- tuning: adjust numbers only if the request implies it (e.g. "harder", "quick", "chill") or for the player count; stay within sensible ranges.
- look: make it feel like its own game, fitting the theme (a spooky request -> "Creepster", stars or drift, smoke; a kids' party -> "Fredoka", pill, confetti). Use only these values:
  font: ${Object.keys(FONTS).map((f) => `"${f}"`).join(", ")}, or "system"
  shape: rounded | pill | square | sticker;  background: solid | gradient | dots | stripes | stars | drift (+ drift: a SCENERY emoji that floats faintly by, e.g. ☁️ ❄️ 🫧 🍂 ✨, never one of the cast; or "")
  particles: burst | confetti | sparkle | hearts | smoke;  hud: bar | bubble | ribbon
  artStyle (how the characters are drawn): fluent-emoji-flat (clean modern), noto (soft, bubbly), twemoji (crisp, flat), emojione (glossy), fxemoji (bold, playful), game-icons (silhouettes in the accent color: dramatic, retro, fantasy), pixelarticons (pixel art, limited subjects), or system (the phone's own emoji)
  Don't just keep the current look; pick what fits this request.
- Leave "art" as {} (the platform fills it).
- Keep "_describe" as is. Friendly and inclusive; no names of real people unless the request includes them.`,
    input: [
      `Request: ${input.idea ? `"${input.idea}"` : "(none: surprise them)"}`,
      `Title: ${input.plan.title}`,
      `Tagline: ${input.plan.tagline}`,
      `Theme: ${input.plan.theme ?? "(pick one that fits the title)"}`,
      `Players: ${input.plan.playerCount}`,
      `Current config:\n${input.defaultConfig}`,
    ].join("\n"),
    text: { format: zodTextFormat(ConfigSchema, "game_config") },
  });
  const out = response.output_parsed;
  if (!out) throw new Error(`No config returned (status=${response.status})`);
  return { configJson: out.configJson, artQueries: out.artQueries, tokens: response.usage?.total_tokens };
}
