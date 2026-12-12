// Rooms POST their final summary here, authenticated with the per-room bearer secret.

import type { ResultsPost } from "@gamenight/shared";
import { recordResults } from "@/lib/games";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const auth = request.headers.get("authorization") ?? "";
  const secret = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  let body: ResultsPost;
  try {
    body = (await request.json()) as ResultsPost;
  } catch {
    return Response.json({ error: "bad json" }, { status: 400 });
  }
  if (!body?.summary || body.roomId !== id || !Array.isArray(body.summary.standings)) {
    return Response.json({ error: "bad body" }, { status: 400 });
  }
  const outcome = await recordResults(id, secret, body.summary);
  const status = { ok: 200, duplicate: 409, unauthorized: 401, not_found: 404 }[outcome];
  return Response.json({ outcome }, { status });
}
