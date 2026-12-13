// Admin: inspect and seed the game library. Requires "Authorization: Bearer $ADMIN_TOKEN".

import { config } from "@/lib/config";
import { db } from "@/lib/db";
import { seedLibrary } from "@/lib/games";
import { listTemplates } from "@/lib/library";

export const dynamic = "force-dynamic";

function authorized(req: Request): boolean {
  return !!config.adminToken && req.headers.get("authorization") === `Bearer ${config.adminToken}`;
}

export async function GET(req: Request) {
  if (!authorized(req)) return new Response("Unauthorized", { status: 401 });
  const templates = listTemplates(200).map(({ default_config: _c, archive_path: _a, ...t }) => t);
  const seeding = db()
    .prepare("SELECT id, theme AS idea, status, title, error FROM games WHERE group_id = 'library-seed' ORDER BY created_at DESC LIMIT 50")
    .all();
  const usage = db()
    .prepare(
      `SELECT mode, COUNT(*) AS games, SUM(design_tokens) AS design_tokens, SUM(build_tokens) AS build_tokens
       FROM games WHERE build_started_at > ? GROUP BY mode`,
    )
    .all(Date.now() - 24 * 60 * 60 * 1000);
  return Response.json({ templates, seeding, last24h: usage });
}

export async function POST(req: Request) {
  if (!authorized(req)) return new Response("Unauthorized", { status: 401 });
  const body = (await req.json().catch(() => null)) as { ideas?: unknown } | null;
  const ideas = Array.isArray(body?.ideas) ? body.ideas.filter((i): i is string => typeof i === "string" && !!i.trim()).slice(0, 20) : [];
  if (ideas.length === 0) return Response.json({ error: "ideas: string[] required" }, { status: 400 });
  const gameIds = await seedLibrary(ideas);
  return Response.json({ started: gameIds }, { status: 202 });
}
