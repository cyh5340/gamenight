import { after } from "next/server";
import type { bot as Bot } from "@/lib/bot";

// The bot (and its Linq adapter, which needs credentials) loads on the first request,
// not at build time.
export const dynamic = "force-dynamic";

type Platform = keyof typeof Bot.webhooks;

interface Context {
  params: Promise<{ platform: string }>;
}

async function handleRequest(request: Request, context: Context) {
  const { platform } = await context.params;
  const { bot } = await import("@/lib/bot");

  const handler = bot.webhooks[platform as Platform];

  if (!handler) {
    return new Response(`Unknown platform: ${platform}`, { status: 404 });
  }

  return handler(request, {
    waitUntil: (task) => after(() => task),
  });
}

// Some platforms (e.g. WhatsApp and Messenger) verify the webhook with a GET
// request before they deliver events over POST.
export const GET = handleRequest;
export const POST = handleRequest;
