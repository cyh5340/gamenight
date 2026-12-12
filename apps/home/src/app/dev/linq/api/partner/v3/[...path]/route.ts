// Dev-only stand-in for the few Linq Partner API v3 endpoints the bot calls.
// The real @linqapp/sdk is pointed here via baseURL when FAKE_CHAT=1.
// Response shapes follow the OpenAPI spec (SendMessageResponse, ErrorResponse).

import { FAKE_CHAT } from "@/lib/config";
import { fakeChatInfo, fakeIsOptedOut, recordFakeOutbound } from "@/lib/dev/fake";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ path: string[] }> };

function linqError(status: number, code: number, message: string) {
  return Response.json(
    { success: false, error: { status, code, message, doc_url: `https://docs.linqapp.com/channel/imessage/error/codes/` }, trace_id: "fake" },
    { status },
  );
}

export async function POST(req: Request, ctx: Ctx) {
  if (!FAKE_CHAT) return new Response("Not found", { status: 404 });
  const { path } = await ctx.params;
  if (path[0] === "chats" && path[2] === "messages" && path.length === 3) {
    const chatId = path[1]!;
    const body = (await req.json()) as { message: { parts: { type: string; value: string }[] }; override_optout?: boolean };
    const parts = body.message?.parts ?? [];
    if (parts.some((p) => p.type === "link") && parts.length > 1) {
      return linqError(400, 1004, "A link part must be the only part in its message");
    }
    if (fakeIsOptedOut(chatId) && !body.override_optout) {
      return linqError(403, 2024, "Recipient asked you to stop messaging them");
    }
    const sent = recordFakeOutbound(chatId, parts);
    return Response.json(
      {
        chat_id: chatId,
        message: { id: sent.id, parts, created_at: sent.created_at, sent_at: sent.created_at, delivery_status: "sent", is_read: false },
      },
      { status: 202 },
    );
  }
  return linqError(404, 2002, `Fake Linq API doesn't implement POST /v3/${path.join("/")}`);
}

export async function GET(_req: Request, ctx: Ctx) {
  if (!FAKE_CHAT) return new Response("Not found", { status: 404 });
  const { path } = await ctx.params;
  if (path[0] === "chats" && path.length === 2) return Response.json(fakeChatInfo(path[1]!));
  return linqError(404, 2002, `Fake Linq API doesn't implement GET /v3/${path.join("/")}`);
}
