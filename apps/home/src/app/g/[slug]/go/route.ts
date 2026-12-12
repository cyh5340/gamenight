// Humans land here via JS from /g/:slug. Counts the open, then forwards to the live room
// with its join key. If the room is gone, back to the results page.

import { db } from "@/lib/db";
import { getGameBySlug } from "@/lib/games";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const game = getGameBySlug(slug);
  if (!game) return new Response("Not found", { status: 404 });
  if (game.status !== "live" || !game.room_url) {
    return new Response(null, { status: 302, headers: { location: `/g/${slug}` } });
  }
  db().prepare("UPDATE games SET link_opens = link_opens + 1 WHERE id = ?").run(game.id);
  const target = new URL(game.room_url);
  if (game.room_key) target.searchParams.set("k", game.room_key);
  return new Response(null, { status: 302, headers: { location: target.toString(), "cache-control": "no-store" } });
}
