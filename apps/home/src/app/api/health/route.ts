import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export function GET() {
  db().prepare("SELECT 1").get(); // fails loudly if the data dir is unusable
  return Response.json({ ok: true, sha: process.env.GIT_SHA ?? "dev" });
}
