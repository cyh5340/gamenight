# 🎄 Game Night

Party games for iMessage group chats. Add the Game Night number to your group, type `/play`, tap the link, and play on your phone. Nothing to install, no accounts. When the game ends, the results land back in the chat.

Built for **Merry Shipmas (NERDCONF)** on [Linq](https://docs.linqapp.com/channel/imessage) (iMessage) and [Luxor Sandbox](https://luxor.ai/docs/sandbox/quickstart).

## Starting code (disclosure)

The first commit (`ccfdf11`) is the **unmodified output of the Vercel Chat SDK scaffold**:

```
pnpm create chat-sdk@latest home --adapter linq memory -y   # create-chat-sdk 0.7.2
```

That produced `apps/home/` with a Next.js webhook route, a ~20-line echo bot (`src/lib/bot.ts`), an in-memory state adapter, and agent docs (`AGENTS.md`, `CLAUDE.md`, `.claude/skills`, `.agents/skills`). Everything else in this repo was written after that commit. No other templates were used. Third-party libraries are listed in each `package.json`.

## How it works

Every `/play` gets a brand-new game, invented and built on the spot by two agents:

1. **Linq agent** (`apps/home/src/lib/agents/linq-agent.ts`), on the chat side. It reads only what was typed after `/play`, the group's size and its recent game titles (never chat history). It asks OpenAI (Responses API, strict JSON schema) to design a game that fits the Luxor sandbox's limits, and writes a build prompt.
2. **Luxor agent** (`apps/home/src/lib/agents/luxor-agent.ts`) restores a sandbox from the builder snapshot and runs **OpenAI's Codex CLI** (`codex exec`, preinstalled on Luxor's base image) in it against a build contract (`agents/contract.ts`) and a starter kit (`apps/room/kit`). The build must pass a self-test where bot players finish a full game. The agent then starts the game, exposes its port and returns the preview URL.
3. The Linq side posts the stable `/g/:slug` link in the chat. When the game ends it posts the results back to home, the bot shares them, and the sandbox is terminated.

The OpenAI key never enters the sandbox. The VM only sees `secrets://OPENAI_API_KEY`, and Luxor's transparent injection swaps in the real key outside the VM. The room secret and join key are given only to the game process, not to the build agent.

```
 iMessage group ──► Linq ──webhook (Standard Webhooks HMAC)──► HOME sandbox (sticky, one)
      ▲                                                        ├─ Chat SDK + Linq adapter: verify, parse, route
      │                                                        ├─ commands: /play /gamenight /scores /mute /help
      │◄──────── Linq API (text, then link part) ──────────────┤
      │                                                        ├─ SQLite in ~/gamenight-data (counts, games, results)
      │                                                        ├─ scheduler: game nights, room expiry, nudges
      │   /g/:slug  (stable link + Open Graph preview)         ├─ RoomProvider: Local (dev) | Luxor (prod)
      │        │                                               └─ POST /api/rooms/:id/results (per-room secret)
      │        ▼  (JS forward + join key)                                    ▲
 Players' phones ──Socket.IO (polling → WebSocket)──► ROOM sandbox (one per game, ~4h max) ─┘
                                                      ├─ authoritative game state + server timers
                                                      └─ Preact client, same origin
```

- Every link in chat points at `/g/:slug` on home, never at a room URL (room URLs die with the room). While a game is live the page forwards players to the room; afterwards it shows results and the season leaderboard.
- The forward is done in JS, so link-preview fetchers, which don't run JS, always see the Open Graph tags (`🎄 Game Night: Who Said It?`).
- Games are pure state machines in `packages/shared` (`reduce`, `tick`, `view`, `summarize`), unit tested. The room server just runs them.

## Repo layout

```
apps/home        Next.js: bot, webhook route, /g/:slug pages, results API, scheduler, fake chat (/dev/chat)
apps/room        Express + Socket.IO game server and Vite + Preact phone client (one origin/port)
packages/shared  Types, game state machines, scoring, socket protocol, chat copy (vitest)
apps/room/kit    Starter every generated game is built on (plumbing: health, join key, tokens, results)
scripts/         dev.ts (local dev), build-builder-snapshot.ts, rooms-cleanup.ts
```

## Run it locally

Requires Node ≥ 22.13 (uses the built-in `node:sqlite`) and pnpm.

```bash
pnpm install
pnpm dev        # home on :3000, rooms on :8100+, prints a LAN URL + QR code
pnpm test       # all unit tests
```

Locally, `GAME_BUILDER=local` (the default) skips Luxor and serves the built-in Who Said It? room, so the whole loop runs at no cost. Without `OPENAI_API_KEY`, the Linq agent returns a canned spec.

With no `LINQ_API_KEY`, `pnpm dev` runs in **fake chat mode**. Open `/dev/chat` (on your laptop or by scanning the QR code), pick a fake member, and type `/play`. The fake chat sends real signed Linq-format webhooks into the bot, and the bot answers through the real Linq SDK pointed at a local stand-in API, so the whole path is exercised without a token. Tap the link to play from real phones on the same Wi-Fi.

Bot players for testing: `pnpm --filter @gamenight/room sim --url http://localhost:8100 --key <k> --players 4`.

## Deploy (Luxor, no Vercel/GitHub needed)

The sandboxes host everything. With `.env` filled in (see `.env.example`):

```bash
pnpm luxor:check        # one tiny throwaway sandbox: network mode + what it can reach (cents)
pnpm setup:secrets      # saves OPENAI_API_KEY as a Luxor secret + injection policy for the build agent
pnpm snapshot:builder   # builder snapshot for generated games; saves ROOM_SNAPSHOT_ID to .env
pnpm deploy:home        # sticky home sandbox: upload HEAD, build, public URL, Linq webhook, systemd
pnpm rooms:cleanup --dry-run   # list/terminate orphaned game sandboxes
```

`deploy:home` generates `PUBLIC_URL` from the sandbox's preview URL, registers the Linq webhook at `PUBLIC_URL/api/webhooks/linq`, and writes `PUBLIC_URL`, `LINQ_WEBHOOK_SECRET`, `LINQ_WEBHOOK_SUBSCRIPTION_ID` and `LUXOR_HOME_SESSION_ID` back into `.env`. It's idempotent: rerun it after each commit to redeploy. `--fake-chat` deploys without real Linq traffic, and `--no-webhook` skips the webhook step.

## Configuration

See [`.env.example`](.env.example). Secrets come from environment variables only.

## Privacy

- The bot receives every group message through Linq webhooks. It **never stores message text**. It keeps per-group daily message **counts** (for activity metrics) and a keyed hash of each sender's Linq handle id (to count unique members and RSVPs). No phone numbers are stored.
- Game content (the lines players write) is typed into the game itself, not taken from chat history. It's kept only in the game summary (e.g. the funniest line).
- Opt-out: exact `STOP`/`UNSUBSCRIBE`/etc. (and phrases like "please stop messaging us") make the bot go quiet in that group, with one confirmation. Nudges are at most one per 7 days after 5 quiet days, never to muted groups, and never twice without a reply in between. `/mute` turns nudges off.

## Status

See [CHANGELOG.md](CHANGELOG.md). Milestones: M0 local playable ✅ · M1 Luxor rooms · M2 real Linq · M3 Game 2, nudges, OG polish · M4 metrics, load test, demo.
