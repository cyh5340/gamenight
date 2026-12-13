// Admin: grant credit to a chat by hand (until payments exist).
//   POST { "payToken": "<from the chat's /c/ link>", "cents": 500, "note": "beta tester" }
// Requires "Authorization: Bearer $ADMIN_TOKEN".

import { config } from "@/lib/config";
import { applyCredit, centsToMc, formatCredits } from "@/lib/credits";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!config.adminToken || req.headers.get("authorization") !== `Bearer ${config.adminToken}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as { payToken?: string; chatId?: string; cents?: number; note?: string } | null;
  const cents = Number(body?.cents);
  if (!body || !Number.isFinite(cents) || cents === 0 || Math.abs(cents) > 100_000) return Response.json({ error: "cents required" }, { status: 400 });
  const chat = (body.payToken
    ? db().prepare("SELECT id FROM groups WHERE pay_token = ?").get(body.payToken)
    : db().prepare("SELECT id FROM groups WHERE id = ?").get(body.chatId ?? "")) as { id: string } | undefined;
  if (!chat) return Response.json({ error: "chat not found" }, { status: 404 });
  const after = applyCredit(chat.id, cents > 0 ? "topup" : "adjust", centsToMc(cents), body.note ?? "admin");
  return Response.json({ ok: true, balance: formatCredits(after) });
}
