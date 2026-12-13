# 🎄 Game Night

**Text a phone number, get a multiplayer party game made for you, usually in about a minute.**

Game Night is an iMessage bot. Text it `/play <idea>` (1:1 or in a group chat) and two AI agents get to work. One decides what you should play: usually a proven game from the library, re-themed with your own title, colors, characters, wording and difficulty, or a brand-new game when your idea needs one. The other puts it online in its own cloud sandbox. Then the bot texts back a link. Everyone taps it, plays on their phone (no app, no account), and the results come back to the chat.

Built for **Merry Shipmas (NERDCONF)** on [Linq](https://docs.linqapp.com/channel/imessage) (iMessage API) and [Luxor Sandbox](https://luxor.ai/docs/sandbox/quickstart) (cloud VMs), with OpenAI models.

> **Starting code disclosure:** the first commit (`ccfdf11`) is the unmodified output of `pnpm create chat-sdk@latest home --adapter linq memory -y` (create-chat-sdk 0.7.2): a Next.js webhook route, a ~20-line echo bot, an in-memory state adapter, and agent docs (`AGENTS.md`, `CLAUDE.md`, `.claude/skills`, `.agents/skills`). Everything else was written after that commit. No other templates were used.

---

## Contents

1. [Using it](#using-it)
2. [How it works](#how-it-works)
3. [Repo layout](#repo-layout)
4. [Set it up yourself](#set-it-up-yourself)
5. [Local development](#local-development)
6. [Operating it](#operating-it)
7. [Privacy and safety](#privacy-and-safety)
8. [Known limitations](#known-limitations)

---

## Using it

Every game is **visual and interactive**: you play by tapping, dragging, swiping or drawing on the screen. Text-only games aren't built, because those could be played right in the chat. There are two styles, and the designer picks one from your request:
- **Arcade:** a tap/dodge/catch mini-game. With friends, everyone plays at the same time on their own phone with a live shared leaderboard.
- **Party:** round-based visual play where players affect each other, like draw-and-guess, memory or spot-it races, and reaction duels.

**Player count = the people in the chat**, read from Linq's participant list: a 1:1 text gets a **solo** game, a group of 5 gets a 5-player game. Ask for a number to override it (`/play a game for 4 people`).

Text the bot's number. In a **1:1 chat**, `play` on its own works. In a **group chat**, use the slash commands (plain chatter is ignored, so the bot never hijacks a conversation).

| Text | What happens |
|---|---|
| `/play` | Builds a fresh game. Instant reply: *"🎄 Got it! … ready in about 4 min"*. A few minutes later: *"🎮 [Title] is ready! …"* plus a link. |
| `/play <idea>` | Steers the design, e.g. `/play bluffing game about our ski trip`. |
| `/stop` (or "stop game") | Ends the current game, whether it's being built or already live, and shuts its sandbox down. |
| `/new [idea]` (or "new game") | Stops the current game and builds a different one. |
| `/gamenight fri 9pm` | Schedules a game night. 👍 the bot's message to RSVP; the game is built at that time. |
| `/cancel` | Cancels a scheduled game night. |
| `/scores` | The chat's season leaderboard. |
| `/credits` | This chat's Game Night credit, plus a page anyone in the chat can use to top up. |
| `/mute`, `/unmute` | Turns the "it's been quiet, want a game?" nudges off/on. |
| `help` or `/help` | Lists the commands. |

**Each chat has its own game.** `/stop` only affects the chat it's sent in; two people texting the number separately never affect each other. In a group, everyone shares one game.

**Timing** (measured on Luxor): about **3–4.5 minutes** from `/play` to the link. That's design ~30–55s, build ~2.5–3 min, tests ~20s, deploy ~1s. The quoted estimate is the median of the last 10 builds.

> ⚠️ A plain uppercase `STOP` by itself is Linq's opt-out keyword ("stop messaging me"), not "stop the game". Use `/stop`.

---

## How it works

```mermaid
sequenceDiagram
    participant P as Phone (iMessage)
    participant L as Linq
    participant H as Home sandbox (Luxor, always on)
    participant O as OpenAI
    participant G as Game sandbox (Luxor, one per game)

    P->>L: "/play"
    L->>H: webhook (signed, Standard Webhooks)
    H-->>P: "🎄 Got it! … about 4 min" (via Linq API, <1s)
    H->>O: Linq agent: design a game (structured JSON)
    H->>G: Luxor agent: restore snapshot, run Codex CLI
    G->>O: Codex writes the game (key injected by Luxor)
    H->>G: selftest + platform multiplayer check, start, expose port
    H-->>P: "🎮 Title is ready!" + link /g/:slug
    P->>G: players join (Socket.IO)
    G->>H: results (per-room secret)
    H-->>P: winner, best line, roast + link
    H->>G: terminate sandbox
```

### The two agents

| | **Linq agent** — decides *what* to play | **Luxor agent** — *builds and hosts* it |
|---|---|---|
| Code | [`apps/home/src/lib/agents/linq-agent.ts`](apps/home/src/lib/agents/linq-agent.ts) | [`apps/home/src/lib/agents/luxor-agent.ts`](apps/home/src/lib/agents/luxor-agent.ts) |
| Model | OpenAI Responses API with a strict JSON schema (`LLM_MODEL`, default `gpt-5.5`) | OpenAI Codex CLI (`codex exec`), preinstalled on Luxor's base image |
| Decides | Style (arcade / party), player count, title, rules, screens, scoring | All the code, on top of the starter kit |
| Input | Only the text after `/play`, the chat's headcount (from Linq's participant list), and recent game titles. Never chat history. | The design: title, rules, screens, scoring |
| Output | `{ style, playerCount, title, tagline, theme, buildPrompt, estMinutes }` | A public URL for a running, tested game |

### Every game must pass three gates before a link is sent

1. **Build rules** ([`contract.ts`](apps/home/src/lib/agents/contract.ts)): what fits a Luxor sandbox (one process, one port, 1–16 players on phones sized to the chat, no outside internet at runtime, ~4h lifetime). Games are canvas-based and visual, never text games; each phone runs its own animation and only sends scores and actions, never a shared real-time physics world, plus the plumbing Game Night needs (join key, reconnect to the same seat, results callback). Codex builds on a starter kit ([`apps/room/kit`](apps/room/kit)) that already has that plumbing.
2. **Self-test:** a script Codex writes in which bot players (as many as planned; for solo games, 1 and also 3) finish a full game over real sockets.
3. **Platform multiplayer check:** written fresh into the sandbox at check time, so Codex can't edit it. Three players join with different tokens and each must see all three names; a wrong room key must be refused.

If gate 2 or 3 fails, Codex gets the failure output for one repair attempt. If it fails again, the chat gets *"😵 The game I was building fell apart"* instead of a broken link.

### The game library (reuse, personalized)

Most "AI-made" games are new themes on a handful of mechanics, so Game Night reuses mechanics and personalizes everything else.

- **Hand-built library** (`apps/room/library/`): 10 polished games written and tested ahead of time, no AI at play time. Nine run on a shared **arcade engine** (`_engine/`: lobby, seeded rounds everyone plays at once, live leaderboard, results, selftest), each adding only its mini-game (`public/game.js`): catch, tap targets, dodge, stack, flick-into-a-goal, flap, slice, memory match, reaction duel. The tenth is a live **draw-and-guess** (2+ players). `pnpm library:check` runs every game's selftest plus the platform acceptance check locally.
- Every game reads everything a player notices from `game.config.json`: title, tagline, palette, emoji cast, every on-screen line, tuning (rounds, speeds, spawn rates…). The platform check rejects hard-coded titles. Tab titles stay `<title> · Game Night`.
- On `/play <idea>` the Linq agent (one small OpenAI call) sees the library games that fit the chat's size and:
  - **Re-themes** the closest one, even loosely ("basketball" → flick, "ninja" → slice). It writes a new config for this person (title, colors, characters, wording, difficulty), merged onto the game's own shape so nothing can break. The game is copied from the VM image, re-checked and started. Seconds, ~3k tokens.
  - Only when **nothing is even close** (snake, tetris, a maze…): it **searches GitHub** for small, permissively licensed (MIT, Apache-2.0, BSD, ISC…) JavaScript/TypeScript games with that mechanic, and a Codex build in the chat's VM adapts one (or builds from scratch if none fits). Arcade builds start from the engine, so Codex only writes the mini-game. The adapted game keeps its license file (`THIRD_PARTY_LICENSE`); the repo and license are recorded from GitHub's data, not the agent's word. Capped by the fresh-build limits and charged to chat credits.
- **Each re-theme also gets its own look and art:** the same AI call picks a font, shapes, an animated background, scoring effects and a score-bar style, plus search words for every character. The server then downloads just that game's images (Iconify, permissive sets only, license checked per request) and font (Google Fonts) into the game's folder. Nothing is pre-stored; anything not found stays an emoji. Credits are shown in the lobby.
- Every new game (hand-built, adapted or built) joins the library, and within ~30 min it's **baked into the VM image** (`image.ts`): a new Luxor snapshot with every library game ready to run under `/home/tenki/library/<id>-<hash>/`. Chat VMs created afterwards start with it; older chat VMs get it uploaded when needed.
- A re-theme that fails its checks falls back to a build (if allowed); a game that fails 3 times is retired. The original Codex-built seeds (mostly single-player designs) are retired in favor of the hand-built games.

### Groups: let the bot start them

A group someone creates on their phone works when it's all-iPhone (iMessage) or all-RCS Android. A mixed iPhone + Android group becomes an MMS group text, which doesn't reach the bot. So the bot starts groups itself, and people opt in:

1. The host texts the bot 1:1 `/group` and gets a code, e.g. TACO42.
2. Friends text `join TACO42` (or just `TACO42`) to the bot's number. The host hears "…5258 joined".
3. The host texts `/group go`: the bot creates one group with everyone (Linq mixes iMessage and RCS/SMS in one chat) and opens it with a link-free welcome that says how to opt out.

Codes last 2 hours; `/group cancel` drops one. `/group <numbers>` adds friends directly if they've texted the bot before (a sandbox line can't text anyone else). Limits: 8 friends per group, 3 groups per person per day. Only chat ids are stored; numbers are looked up from Linq when the group is created.

### Seeing each other: ghosts and reactions

In arcade games everyone plays the same seeded round at once, sees a live mini-leaderboard, and sees the other players as see-through **ghosts** with name tags (or their fingers, in tap games), about 10 updates a second. A 😄 button sends emoji reactions to everyone. Each player controls this with checkboxes (⚙️ Settings): show others, let others see me, show reactions. Ghosts never affect scores.

### Saved games per chat

Every game a chat makes goes on its list. `/games` shows it; reply with a number (or `/play 2`) to play one again in seconds, with no AI: the playable copy is kept on the chat's VM, and if that's gone it's rebuilt from its library game and saved config. `/forget 2` removes one. How many a chat keeps depends on its plan (`PLAN_SAVED_GAMES`, default free 5 / plus 20 / pro 100), or a per-chat override set with `POST /api/admin/chats`. When full, the least recently played game makes room.

### One VM per chat, paused when idle, paid by chat credits

- Each chat gets **its own Luxor VM** on its first game. Every game that chat plays is built and served inside it, one at a time on one port, so the chat keeps **one stable link**.
- With nobody connected for 10 minutes (and no game being set up), the VM is **paused**: compute stops billing, and the game and its state are kept. Opening a game link **resumes** it in ~2–3 s, measured on Luxor, with the same process and the same URL.
- **Credits:** every chat has a balance (new chats get starter credit) and a ledger. It's charged for running time, paused time, and each game (re-themed or brand-new; prices are in `.env`). `/credits` shows the balance and a credits page.
  - At zero: no new games, the live game ends, the VM pauses, and the chat is told once.
  - After `CREDIT_GRACE_DAYS` at zero (or `VM_INACTIVE_DELETE_DAYS` unused), the VM and its saved games are **deleted**.
  - Payments aren't wired up yet; `POST /api/admin/credits` grants credit by hand.

### Links, results, cleanup

- The chat only ever gets `/g/:slug` links on the home server, never raw sandbox URLs (those die with the sandbox). While a game builds, the page shows the time remaining. While it's live, the page forwards to the game. Afterwards, it shows results and the season leaderboard. The page has Open Graph tags so iMessage renders a preview card.
- When a game ends, it POSTs its results to home with a per-room secret. Home posts a short summary to the chat and terminates the sandbox. Every game sandbox also has a 4-hour maximum lifetime as a cost backstop.
- If the home server restarts mid-build (e.g. during a deploy), interrupted builds resume automatically on startup. A build stuck for more than 30 min (the build and repair limits plus margin) is scrapped and the chat is told to try again.

---

## Repo layout

```
apps/home/                 Next.js app that runs in the always-on home sandbox
  src/lib/bot.ts           receives Linq webhooks (Chat SDK + Linq adapter), routes commands
  src/lib/commands.ts      command parsing (+ tests)
  src/lib/games.ts         game lifecycle: start, stop, schedule, results, leaderboard, recovery
  src/lib/agents/          linq-agent.ts, luxor-agent.ts, contract.ts (build rules + platform check)
  src/lib/messenger.ts     outbound texts via the Linq SDK (link parts, opt-out handling)
  src/lib/db.ts            SQLite (node:sqlite) in ~/gamenight-data
  src/lib/scheduler.ts     game-night launches, sandbox expiry, nudges, restart recovery
  src/app/g/[slug]/        the link page (+ preview image)
  src/app/api/             webhooks, results callback, health
  src/app/dev/chat/        fake group chat for local testing
apps/room/kit/             starter that every generated game is built on (copied into each game sandbox)
apps/room/                 built-in "Who Said It?" game, used by the free local builder in dev
packages/shared/           shared types + the Who Said It? state machine (tested)
scripts/                   setup and deploy tools (see below)
```

---

## Set it up yourself

### 1. Accounts and keys you need

| Service | What for | Where to get it | `.env` variable |
|---|---|---|---|
| **Linq** | The iMessage phone number and API | [dashboard.linqapp.com/api-tooling](https://dashboard.linqapp.com/api-tooling) → Generate new token | `LINQ_API_KEY` |
| **Luxor** | Cloud sandboxes for the home server and every game | [app.luxor.ai](https://app.luxor.ai) → Sandbox → API Keys (key starts with `lx_`) | `LUXOR_API_KEY` |
| **OpenAI** | Designs games (Linq agent) and writes them (Codex) | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) | `OPENAI_API_KEY` |

You also need **Node ≥ 22.13** and **pnpm** on your laptop.

### 2. Fill in `.env`

```bash
pnpm install
cp .env.example .env      # then paste the three keys above
```

You don't fill in the rest by hand:

| Variable | Filled by |
|---|---|
| `HASH_SECRET`, `ADMIN_TOKEN` | Any random string (`openssl rand -base64 32`) |
| `ROOM_SNAPSHOT_ID` | `pnpm snapshot:builder` |
| `PUBLIC_URL`, `LINQ_WEBHOOK_SECRET`, `LINQ_WEBHOOK_SUBSCRIPTION_ID`, `LUXOR_HOME_SESSION_ID` | `pnpm deploy:home` |
| Everything else | Optional; defaults are documented in [`.env.example`](.env.example) |

Set `GAME_BUILDER=luxor` to build real games on Luxor (the default `local` is for development).

### 3. Run these once, in order

| Command | What it does | Cost |
|---|---|---|
| `pnpm luxor:check` | Creates one tiny throwaway sandbox and reports whether your workspace network is restricted and what it can reach. | fractions of a cent |
| `pnpm setup:secrets` | Saves `OPENAI_API_KEY` as a Luxor secret plus a policy, so game sandboxes can use the key without it ever entering the VM. | free |
| `pnpm snapshot:builder` | Prepares the snapshot every game sandbox starts from (base image + starter kit). Saves `ROOM_SNAPSHOT_ID`. | a few sandbox-minutes + storage |
| `pnpm deploy:home` | Creates the always-on home sandbox, uploads and builds the committed code, gets its public URL, registers the Linq webhook, and runs the server under systemd. | ~$2/day while running |

Then text your Linq number `/play`.

> **Only committed code is deployed.** `deploy:home` uploads `git HEAD`, so commit first. Rerun it after each change; it's safe to repeat.

---

## Local development

No keys, no cost, no real texts:

```bash
pnpm dev     # prints a LAN URL + QR code
```

Open **`/dev/chat`** on your laptop (or scan the QR code with your phone). It's a fake group chat that sends real signed Linq-format webhooks into the real bot, which replies through the real Linq SDK pointed at a local stand-in API. `pnpm dev` uses the **local builder**: instead of generating a game on Luxor it serves the built-in Who Said It? game, so the whole loop runs instantly and free. To test real generation locally, set `DEV_GAME_BUILDER=luxor`.

```bash
pnpm test        # unit tests (commands, time parsing, ETA, game logic, room server)
pnpm typecheck
```

---

## Operating it

| Task | How |
|---|---|
| Ship a code change | commit, then `pnpm deploy:home` |
| Change the starter kit (`apps/room/kit`) | `pnpm snapshot:builder`, then `pnpm deploy:home` |
| See / grow the game library | `pnpm seed:library --status` / `pnpm seed:library` |
| See running sandboxes / kill leftovers | `pnpm rooms:cleanup --dry-run`, then without `--dry-run` |
| Stop a game as a player | text `/stop` |
| Check the server is up | `curl $PUBLIC_URL/api/health` → `{"ok":true,"sha":"<deployed commit>"}` |

**Costs and guards.** At Luxor list price the home sandbox is ~$2/day. Each chat's VM (1 vCPU / 2 GB) is ~$0.08/hour while running and is **paused after 10 minutes with nobody connected** (the home server polls `/healthz`). Paused state counts as Luxor storage ($0.20/GiB-month). A measured build used ~2.7k tokens to design and ~48k tokens for Codex to build; each Codex run is also limited to 12 minutes (24 with the repair pass). Fresh Codex builds (the expensive path) are capped by `CHAT_BUILDS_PER_DAY` (default 5 per chat), `MAX_CONCURRENT_BUILDS` (8) and `DAILY_BUILD_CAP` (150 per 24h). Past those limits, `/play` re-themes a library game instead. Any game, re-themed or fresh, is capped by `CHAT_GAMES_PER_DAY` (20) and `MAX_CONCURRENT_STARTS` (30). Over a limit, the bot replies with a friendly message. Every game's design and build token counts are stored in the `games` table.

---

## Privacy and safety

- **No message text is stored.** The bot keeps per-chat daily message *counts* and a keyed hash of each sender's Linq handle id. No phone numbers.
- **Game content comes from players**, typed into the game, never from chat history. The Linq agent only sees the text after `/play`.
- **The OpenAI key never enters a game sandbox.** The VM only sees `secrets://OPENAI_API_KEY`; Luxor swaps in the real key outside the VM, only for `api.openai.com`. Room secrets go to the game process, not to the build agent.
- **Webhooks are verified** (Standard Webhooks HMAC). Forged requests get 401.
- **Opt-out:** `STOP`, `UNSUBSCRIBE` and similar (and phrases like "please stop messaging us") silence the bot in that chat, with one confirmation, following [Linq's best practices](https://docs.linqapp.com/channel/imessage/getting-started/best-practices/). Nudges: at most one per 7 days, only after 5 quiet days, never to muted chats, and never twice without a reply in between.

---

## Known limitations

- **Deploying home interrupts builds in progress.** They resume automatically after the restart, but those players wait a few extra minutes.
- **Multiplayer is guaranteed at the lobby level** (the platform check). Whether the rounds themselves are fully interactive relies on Codex's own self-test.
- **No per-build token cap** for Codex (the CLI has no such flag); the 12-minute timeout per Codex run and the daily build caps are the backstops.
- **Linq lines:** Linq warns that a line starting ~50+ new conversations a day can be flagged. A public launch on a single number needs more lines from Linq.
- Codex first tries a WebSocket connection, which Luxor's key-injection proxy doesn't support, then falls back to HTTPS (~7s).

See [CHANGELOG.md](CHANGELOG.md) for the full history.
