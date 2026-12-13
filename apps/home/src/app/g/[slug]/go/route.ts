// Humans land here via JS from /g/:slug. Counts the open, then forwards to the live room
// with its join key (also a finished game still running in its chat VM). If the room is
// gone, back to the results page.

import { resumeChatVm } from "@/lib/chat-vm";
import { db } from "@/lib/db";
import { getGameBySlug, getGroup, stillPlayable } from "@/lib/games";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const game = getGameBySlug(slug);
  if (!game) return new Response("Not found", { status: 404 });
  if (!stillPlayable(game) || !game.room_url) {
    return new Response(null, { status: 302, headers: { location: `/g/${slug}` } });
  }
  // The chat's VM may be asleep: wake it (~2s) and wait for the game to answer.
  const chat = getGroup(game.group_id);
  if (chat?.vm_ref && game.provider_ref === chat.vm_ref) {
    const url = await resumeChatVm(game.group_id).catch(() => null);
    if (!url) return new Response(null, { status: 302, headers: { location: `/g/${slug}` } });
    for (let i = 0; i < 40; i++) {
      const ok = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok).catch(() => false);
      if (ok) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    db().prepare("UPDATE games SET last_active_at = ? WHERE id = ?").run(Date.now(), game.id);
  }
  db().prepare("UPDATE games SET link_opens = link_opens + 1 WHERE id = ?").run(game.id);
  const target = new URL(game.room_url);
  if (game.room_key) target.searchParams.set("k", game.room_key);
  return new Response(null, { status: 302, headers: { location: target.toString(), "cache-control": "no-store" } });
}
