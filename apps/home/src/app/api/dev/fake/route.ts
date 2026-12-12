import { FAKE_CHAT } from "@/lib/config";
import { FAKE_CHATS, FAKE_MEMBERS, fakeReact, fakeReset, fakeSend, fakeTranscript } from "@/lib/dev/fake";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!FAKE_CHAT) return new Response("Not found", { status: 404 });
  const chatId = new URL(req.url).searchParams.get("chatId") ?? FAKE_CHATS[0]!.id;
  return Response.json({ chats: FAKE_CHATS, members: FAKE_MEMBERS, messages: fakeTranscript(chatId) });
}

export async function POST(req: Request) {
  if (!FAKE_CHAT) return new Response("Not found", { status: 404 });
  const body = (await req.json()) as { action: string; chatId: string; memberId?: string; text?: string; messageId?: string; added?: boolean };
  const member = FAKE_MEMBERS.find((m) => m.id === body.memberId);
  if (!FAKE_CHATS.some((c) => c.id === body.chatId)) return Response.json({ error: "unknown chat" }, { status: 400 });
  switch (body.action) {
    case "send":
      if (!member || !body.text?.trim()) return Response.json({ error: "member and text required" }, { status: 400 });
      return Response.json(await fakeSend(body.chatId, member, body.text.trim()));
    case "react":
      if (!member || !body.messageId) return Response.json({ error: "member and messageId required" }, { status: 400 });
      return Response.json(await fakeReact(body.chatId, member, body.messageId, body.added !== false));
    case "reset":
      fakeReset(body.chatId);
      return Response.json({ ok: true });
    default:
      return Response.json({ error: "unknown action" }, { status: 400 });
  }
}
