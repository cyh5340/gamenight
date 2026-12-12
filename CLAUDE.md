# gc-games: weekly vibe-coded games for group chats

Hackathon project. A bot lives in an iMessage group chat (2+ people) via Linq. Every week (and on demand when someone texts "drop") it generates a small, chill, funny browser game, hosts it, and texts the group a link to play.

## Stack
- Node + Express (`server.js`), ES modules
- `lib/linq.js`: Linq client (send, webhook verify, inbound parsing)
- `lib/generate.js`: OpenAI generates ONE self-contained HTML file (inline CSS/JS, canvas, no external assets), with retries and fallback
- `lib/memory.js`: in-memory rolling chat context (anonymized), never written to disk
- Games are saved to `public/games/` (gitignored except `fallback.html`) and served by the same server
- Local dev: `npm run dev` + `ngrok http 3000`; set `PUBLIC_URL` in `.env` to the ngrok URL; `node --env-file=.env scripts/subscribe.js` once to create the webhook subscription

## Linq docs (read these before changing Linq code; do not guess endpoints or payloads)
- LLM-friendly index: https://docs.linqapp.com/channel/imessage/llms.txt
- Webhook events (inbound `message.received`): https://docs.linqapp.com/channel/imessage/guides/webhooks/events/index.md
- Webhook subscriptions: https://docs.linqapp.com/channel/imessage/guides/webhooks/subscriptions/index.md
- Send message to existing chat: https://docs.linqapp.com/channel/imessage/api/resources/chats/subresources/messages/methods/send/index.md
- Group chats: https://docs.linqapp.com/channel/imessage/guides/chats/group-chats/index.md
- OpenAPI spec (source of truth): https://cdn.linqapp.com/openapi/linq-api-v3.yaml

Known facts (from the docs, 2026-12-12):
- Base URL `https://api.linqapp.com/api/partner/v3`, auth `Authorization: Bearer <key>`.
- Send: `POST /chats/{chatId}/messages`, body `{"message":{"parts":[{"type":"text","value":"..."}]}}`. Not yet tested against the live API.
- Link preview: part `{"type":"link","value":"https://..."}` must be the ONLY part in its message. Consecutive text parts are invalid.
- Inbound payload (2026-02-03): chat id `data.chat.id`, group flag `data.chat.is_group`, sender `data.sender_handle.handle`, own message `data.sender_handle.is_me`, `data.direction` (`inbound`/`outbound`), text in `data.parts[]` where `type === "text"` → `value`. Dedupe on top-level `event_id`. Older version (2025-01-01): `data.chat_id`, `data.from`, `data.is_from_me`, `data.message.parts`.
- Webhook version is picked by the subscription's `target_url` query: `?version=2026-02-03`.
- Signature (Standard Webhooks): headers `webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1,<base64>`, may be several space-separated). HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`, key = base64-decoded secret without `whsec_`. Reject timestamps older than 5 min. Secret = `signing_secret` from the create-subscription response, shown once.
- Group chats do NOT support delivery or read receipts. (The group-chat guide says typing indicators DO work; the original spec said they don't. Unverified.)
- @mentions work in group chats only: text part with `mention: "<handle>"`, optional `mention_range`.
- Creating a group via `POST /chats`: the first message must not contain links.

## Roadmap (in order)
1. Get "drop" working end to end in a real group chat (verify sendText against the live API, webhook signature verification)
2. Validate each generated game before sending: load it in headless Chromium (Playwright), fail on console errors or blank canvas, regenerate up to 2x, fall back to a known-good game. (A cheap static check exists in `lib/generate.js` for now.)
3. Weekly scheduler (Sunday drop per active group)
4. Score reporting: game posts score to `/score` (the hook is injected, endpoint only logs), bot announces new high scores in the chat
5. Friday theme vote for next week's game
6. Deploy (Railway or Render) so it runs without a laptop
7. Sponsor integrations: Fetch.ai (register agent on Agentverse, Agent Chat Protocol, usable via ASI:One; check this event's hackpack), Luxor sandboxes for the game check, Lovable for a landing page / game archive

## Rules
- Keep messages in memory only, use them just to riff on inside jokes; never store raw chat logs or phone numbers in files.
- Game tone: gentle teasing, nothing mean or about sensitive personal stuff.
- Never commit `.env`.
- Demo must survive flaky generation: always have a fallback game.
