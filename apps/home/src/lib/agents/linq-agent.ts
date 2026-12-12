// Linq agent: lives on the chat side. Decides what game this group should get and writes
// the build prompt for the Luxor agent, within the Luxor sandbox's limits.
//
// Privacy: it never sees chat history. Its only inputs are what someone typed after /play,
// rough group size, and titles of this group's recent games (so it doesn't repeat itself).

import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { SANDBOX_LIMITS } from "./contract";

export const GameSpecSchema = z.object({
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

What makes a good Game Night game:
- Social and conversational: the fun comes from the friends themselves (guessing each other, voting on each other, writing funny answers, bluffing), so the results give the group chat something to talk about afterwards.
- Phase-based and lag-tolerant: lobby, a few rounds of answer/vote/reveal, results with playful awards. 5-20 minutes.
- Fresh: don't repeat the group's recent games; vary the mechanic, not just the theme.
- Friendly and inclusive. Content comes from what players type into the game, never from chat history.

It must fit these platform limits (the game runs in a Luxor sandbox):
${SANDBOX_LIMITS}

If the request asks for something outside the limits (e.g. a real-time shooter, voice, pulling in web content), keep its spirit and turn it into something that fits. Write the buildPrompt for an expert engineer: specific rules and numbers, not vibes.`;

let client: Anthropic | null = null;

export async function designGame(input: DesignInput): Promise<GameSpec> {
  if (!process.env.ANTHROPIC_API_KEY) return devSpec(input);
  client ??= new Anthropic();

  const request = [
    `Request: ${input.idea ? `"${input.idea}"` : "(no idea given: surprise them)"}`,
    `Group size: about ${Math.max(3, input.groupSize)} people`,
    `Recent games: ${input.recentTitles.length ? input.recentTitles.join("; ") : "none yet"}`,
    `Local time: ${input.localTime}`,
  ].join("\n");

  const response = await client.beta.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    // On a safety-classifier decline, retry server-side on Anthropic's recommended model.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: { type: "json_schema", schema: z.toJSONSchema(GameSpecSchema) } },
    system: SYSTEM,
    messages: [{ role: "user", content: request }],
  });

  if (response.stop_reason === "refusal") throw new Error("Game design request was declined");
  const text = response.content.find((b) => b.type === "text");
  if (!text || text.type !== "text") throw new Error(`No design returned (stop_reason=${response.stop_reason})`);
  const spec = GameSpecSchema.parse(JSON.parse(text.text));
  return { ...spec, title: spec.title.slice(0, 40), tagline: spec.tagline.slice(0, 120) };
}

/** No API key (local dev / fake chat): a canned spec so the whole flow still runs. */
function devSpec(input: DesignInput): GameSpec {
  return {
    title: "Who Said It?",
    tagline: "Write anonymous hot takes, then guess who wrote what.",
    theme: input.idea || "Holiday hot take",
    buildPrompt: "(dev mode: no ANTHROPIC_API_KEY, so the local builder serves the built-in Who Said It? game)",
    estMinutes: 10,
  };
}
