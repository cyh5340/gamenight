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
    title: "Who Said It?",
    tagline: "Write anonymous hot takes, then guess who wrote what.",
    theme: input.idea || "Holiday hot take",
    buildPrompt: "(dev mode: no OPENAI_API_KEY, so the local builder serves the built-in Who Said It? game)",
    estMinutes: 10,
  };
}
