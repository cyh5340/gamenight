// Admin: a chat's plan and how many games it can keep in /games.
//   POST { "payToken": "<from the chat's /c/ link>", "plan": "plus" }            plan default
//   POST { "payToken": "...", "savedGamesLimit": 12 }                          per-chat override
//   POST { "payToken": "...", "savedGamesLimit": null }                        back to the plan's
// Plans and their limits: PLAN_SAVED_GAMES (JSON). Requires "Authorization: Bearer $ADMIN_TOKEN".
// Lowering a limit doesn't delete anything now; the next saved game trims the list to fit.

import { config } from "@/lib/config";
import { db, type GroupRow } from "@/lib/db";
import { listSavedGames, savedGamesLimit } from "@/lib/saved-games";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!config.adminToken || req.headers.get("authorization") !== `Bearer ${config.adminToken}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as { payToken?: string; chatId?: string; plan?: string; savedGamesLimit?: number | null } | null;
  if (!body) return Response.json({ error: "json body required" }, { status: 400 });
  const chat = (body.payToken
    ? db().prepare("SELECT * FROM groups WHERE pay_token = ?").get(body.payToken)
    : db().prepare("SELECT * FROM groups WHERE id = ?").get(body.chatId ?? "")) as GroupRow | undefined;
  if (!chat) return Response.json({ error: "chat not found" }, { status: 404 });

  if (body.plan !== undefined) {
    if (!(body.plan in config.plans)) return Response.json({ error: `unknown plan; plans: ${Object.keys(config.plans).join(", ")}` }, { status: 400 });
    db().prepare("UPDATE groups SET plan = ? WHERE id = ?").run(body.plan, chat.id);
  }
  if (body.savedGamesLimit !== undefined) {
    const n = body.savedGamesLimit;
    if (n !== null && !(Number.isInteger(n) && n >= 0 && n <= 1000)) return Response.json({ error: "savedGamesLimit: integer 0-1000, or null" }, { status: 400 });
    db().prepare("UPDATE groups SET saved_games_limit = ? WHERE id = ?").run(n, chat.id);
  }
  const after = db().prepare("SELECT plan, saved_games_limit FROM groups WHERE id = ?").get(chat.id) as Pick<GroupRow, "plan" | "saved_games_limit">;
  return Response.json({ ok: true, plan: after.plan, override: after.saved_games_limit, limit: savedGamesLimit(after), saved: listSavedGames(chat.id).length });
}
