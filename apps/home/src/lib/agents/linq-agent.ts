// Linq agent: lives on the chat side. Decides what game this group should get and writes
// the build prompt for the Luxor agent, within the Luxor sandbox's limits. Uses the OpenAI
// Responses API with a strict JSON schema (structured output).
//
// Privacy: it never sees chat history. Its only inputs are what someone typed after /play,
// rough group size, and titles of this group's recent games (so it doesn't repeat itself).

import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { SANDBOX_LIMITS } from "./contract";

export const GameSpecSchema = z.object({
  style: z
    .enum(["social", "arcade"])
    .describe("social = type/vote/guess/bluff rounds; arcade = visual canvas mini-game everyone plays at once with a live shared leaderboard"),
  title: z.string().describe("Catchy game name, max 40 characters"),
  tagline: z.string().describe("One playful sentence for the group chat teaser, max 120 characters, no links"),
  theme: z.string().nullable().describe("Short theme/topic shown in the game, or null"),
  buildPrompt: z
    .string()
    .describe(
      "Complete game design for the coding agent: premise, player count, phases and screens, exactly what players type/tap, scoring, timers, how hidden info is revealed, end-of-game awards, and tone. Concrete enough to build without asking questions.",
    ),
  estMinutes: z.number().int().describe("Expected play time in minutes, 5-20"),
});
export type GameSpec = z.infer<typeof GameSpecSchema>;

export interface DesignInput {
  /** What the person typed after /play (may be empty). */
  idea: string | null;
  /** Members we've seen talk in this chat (a rough player count). */
  groupSize: number;
  /** Titles of this group's last few games, newest first. */
  recentTitles: string[];
  /** Local time description, e.g. "Friday 9:12 PM". */
  localTime: string;
}

const SYSTEM = `You are the game designer for Game Night, a bot that lives in iMessage group chats of friends. When someone types /play, you decide which live multiplayer party game this group should play right now and write the brief for a coding agent that builds it from scratch in a few minutes.

Pick one of two styles:
- SOCIAL: the fun comes from the friends themselves (guessing each other, voting on each other, writing funny answers, bluffing, ranking). Lobby, a few rounds of answer/vote/reveal, results with playful awards. 5-20 minutes.
- ARCADE: a visual, touch-first <canvas> mini-game (dodge, catch, tap, aim, stack, swipe...) drawn with shapes and emoji, that EVERYONE plays at the same time on their own phone. Each round is 20-60 seconds; a live shared leaderboard shows everyone's progress during the round; 3-5 rounds (escalating difficulty or a twist each round), then results with playful awards. Make it ridiculous and themed (e.g. "dodge the falling fruitcakes", "feed the pigeon before it steals your fries").

How to choose:
- A request for something you'd play with your thumbs, or just a noun/odd idea ("pigeon", "haunted toaster", "snowball fight") -> usually ARCADE.
- A request about the group, opinions, stories, trivia, guessing or wordplay -> SOCIAL.
- No request: alternate with the group's recent games so it stays fresh; vary the mechanic, not just the theme.

Always: friendly and inclusive, the results give the group chat something to talk about, and content comes from the game itself or what players type into it, never from chat history.

It must fit these platform limits (the game runs in a Luxor sandbox):
${SANDBOX_LIMITS}

If the request asks for something outside the limits (e.g. a shared-world shooter, voice, pulling in web content), keep its spirit and turn it into something that fits (a shooter becomes an ARCADE target-practice race with a live leaderboard). Write the buildPrompt for an expert engineer: specific rules and numbers, not vibes.`;

let client: OpenAI | null = null;

/** OpenAI by default; LLM_BASE_URL points it at any OpenAI-compatible endpoint (e.g. Nebius). */
const MODEL = process.env.LLM_MODEL || "gpt-5.5";

export async function designGame(input: DesignInput): Promise<GameSpec> {
  const apiKey = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) return devSpec(input);
  // A hung request must never leave a game stuck in "designing".
  client ??= new OpenAI({ apiKey, baseURL: process.env.LLM_BASE_URL || undefined, timeout: 120_000, maxRetries: 1 });

  const request = [
    `Request: ${input.idea ? `"${input.idea}"` : "(no idea given: surprise them)"}`,
    `Group size: about ${Math.max(3, input.groupSize)} people`,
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
  return { ...spec, title: spec.title.slice(0, 40), tagline: spec.tagline.slice(0, 120) };
}

/** No API key (local dev / fake chat): a canned spec so the whole flow still runs. */
function devSpec(input: DesignInput): GameSpec {
  return {
    style: "social",
    title: "Who Said It?",
    tagline: "Write anonymous hot takes, then guess who wrote what.",
    theme: input.idea || "Holiday hot take",
    buildPrompt: "(dev mode: no OPENAI_API_KEY, so the local builder serves the built-in Who Said It? game)",
    estMinutes: 10,
  };
}
