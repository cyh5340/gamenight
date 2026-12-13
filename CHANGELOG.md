# Changelog

## Group codes: friends opt in by texting the bot (2026-12-13)

- `/group` (1:1) gives the host a code like TACO42; friends text "join TACO42" (or just the code) to the bot's number; the host texts `/group go` and the bot creates one group with everyone, iPhone and Android mixed. `/group cancel` drops the code; codes last 2 hours.
- Why: on a sandbox line Linq only lets the bot text people who texted it first (error 2008), and the opt-in flow is better consent anyway: nobody is added to a group without texting the bot themselves. The group is created once everyone's in, because Linq can only add people to an existing group when it's iMessage-only.
- Privacy: only chat ids are stored for the host and joiners; their numbers are looked up from Linq when the group is created. The host is told "…5258 joined" (last 4 digits).
- `/group <numbers>` still works for friends who've texted the bot before.

## /group: the bot starts the group chat (2026-12-13)

- Found in testing: a group someone creates on their phone with mixed iPhone + Android members is an MMS group text ("Text message" on Android), and nothing from it reached our Linq line. RCS-only and iMessage-only groups do arrive.
- New: text the bot 1:1 `/group 555-123-4567, 555-987-6543` and it starts the group through Linq (`POST /v3/chats` with several `to` handles), which mixes services in one chat (iMessage for iPhones, RCS/SMS for Android).
- The first message has no link (Linq rejects that, error 1005), says who started the group (last 4 digits) and how to opt out. Opt-outs are never overridden. Limits: 8 friends per group, 3 groups per person per day (`GROUP_MAX_INVITES`, `GROUP_STARTS_PER_DAY`). Who asked is stored only as a keyed hash.
- Open question for Linq: can the line receive person-created MMS group texts at all?
- Fixed after the first real try: Linq answered 403 / code 2008 "Recipient not allowed" (sandbox lines can only text people who texted them first). The bot now explains that (ask friends to text "hi" first), and only groups that were actually created count toward the daily limit; failed attempts used to lock people out.

## Ghosts, reactions and privacy checkboxes (2026-12-13)

- **Ghosts:** in arcade games every player now sees the others while playing: their character drawn see-through with a name tag (catch, dodge, flap, flick), or their finger for tap/swipe games. Positions go out ~10 times a second as fractions of the screen; the server relays them only during a round, as volatile messages. Purely visual: scoring is unchanged.
- **Checkboxes (⚙️ Settings in the lobby, between rounds, at the end):** "Show other players while playing", "Let others see me while playing" (off = the phone sends no position at all and the server shares none), "Show reactions". All on by default, remembered per phone.
- **Reactions:** a 😄 button sends one of a few emoji (`cast.taunts`, re-themable) that floats up with the sender's name on every screen; 1 per 1.5 s per player.
- The arcade selftest now checks that players receive each other's ghosts and that a player who opted out is never shown.
- Measured through a Luxor preview URL (from one laptop): WebSocket round trip median 51 ms, p90 160 ms, max 547 ms; long-polling median 425 ms. Fine for ghosts and slower head-to-head games; twitch physics would need client-side prediction.

## Saved games per chat: /games, replay by number, per-plan limits (2026-12-13)

- Every game a chat makes is saved to its list. `/games` shows them (numbered, most recently played first); reply with a number (within 15 min) or `/play 2` to play one again; `/forget 2` removes one.
- A replay copies the saved game on the chat's VM (`/home/tenki/saved/<id>`) and starts it: seconds, no AI, free by default (`PRICE_REPLAY_CENTS`). If the copy is gone (e.g. the VM was deleted), it's rebuilt from its library game + saved config, re-fetching its art.
- **Limit per chat:** each chat has a plan (`free` by default); `PLAN_SAVED_GAMES` (JSON) sets each plan's limit (free 5, plus 20, pro 100). An admin can override one chat: `POST /api/admin/chats { payToken, plan | savedGamesLimit }`. When full, the least recently played game makes room and the chat is told.
- Fixed: a finished game was torn down the moment it reported results, so players lost connection on the results screen. Chat-VM games now keep running (results, Play again) until the VM idles out or a newer game replaces them; the link and results page lead back to them.

## Per-game look and on-demand art (2026-12-13)

- **Look regenerated per re-theme** (same single AI call): display font (16 Google Fonts, each checked OFL/Apache), shape (rounded, pill, square, sticker), animated background (solid, gradient, dots, moving stripes, twinkling stars, drifting scenery), scoring particles (burst, confetti, sparkle, hearts, smoke) and score bar (bar, bubbles, notched ribbon). Shared by every game (`_shared/public/look.js`); each library game has its own default look.
- **Art downloaded only when a game needs it, never pre-stored:** the AI gives search words per character; the server finds an icon in the chosen style via Iconify's API (Fluent flat, Noto, Twemoji, EmojiOne, Firefox emoji, game-icons silhouettes tinted to the theme, pixel icons; OpenMoji excluded for share-alike), checks the set's license in the API response, and writes the SVGs plus the font's woff2 into that game's folder in the chat VM. 10 s budget, 1.5 MB cap; anything missing stays an emoji. Measured: 7 characters + font in ~1 s, 40–70 KB.
- **Credits** for licenses that require them are generated and shown in the lobby.
- Drifting scenery can never be a game character (it would look catchable).
- Tests for fetching, keyword fallback, license refusal, tinting and the time budget.

## Hand-built game library, baked into the VM image; GitHub fallback (2026-12-13)

- **Why:** OpenAI spend was ~$20 with almost no players. Nearly all of it was Codex building games from scratch (16 builds on the server plus development tests). Games are now built ahead of time instead of per request.
- **10 hand-built games** in `apps/room/library/`: an arcade engine plus catch, pop (tap targets), dodge, stack, flick, flap, slice, memory and reaction, and a live draw-and-guess. All config-driven, solo and group, checked by `pnpm library:check` (each game's own selftest plus the platform acceptance check) and in headless Chrome at phone size.
- **Synced at startup** into the library (`lib_<id>`); changed games are re-archived; the old Codex-built seeds are retired.
- **VM image updates itself:** when the library has games the image lacks, the home server makes a new Luxor snapshot with them (≥30 min apart; after a failure, 6 h) and new chat VMs start from it. Re-themes copy the baked folder instead of uploading an archive. Old snapshots are kept (TODO: Luxor's docs don't say whether VMs made from a snapshot need it; listed in `settings.previous_snapshot_ids`).
- **Planner** strongly prefers re-theming the closest library game; builds only when nothing is close, and then gives GitHub search keywords.
- **GitHub fallback:** `GET /search/repositories` (permissive licenses only, small, unarchived JS/TS repos). Candidates go into the build prompt; an adapted game keeps the license file and records its source. Optional `GITHUB_TOKEN` raises the search rate limit.
- **Faster, cheaper fresh builds:** arcade builds start from the engine and an example game, so Codex writes one file instead of a whole game.
- Tests: library sync (load, change detection, seed retirement, baked folder names), GitHub filtering, build prompt.

## One VM per chat, paused when idle, chat credits (2026-12-13)

- **Per-chat VMs:** a chat's first game creates its own sticky Luxor VM. Every game that chat plays is built and served inside it (the previous game is stopped first), on one exposed port, so the chat keeps one URL. One-off VMs remain only for library seeding.
- **Pausing:** a chat VM with nobody connected for 10 min (and no game being set up) is paused, not deleted. Opening a link resumes it. Measured live: pause 2.5s, resume and answering in ~3s, same game process and same URL. Games end after 24h unplayed.
- **Credits:** a per-chat balance and ledger (`credit_events`). Starter credit for new chats; charges for running time, paused time, re-themes and fresh builds (configurable). Credit is checked before starting a game, and fresh builds need enough for one. At zero, the live game ends, the VM pauses and the chat is told once; after the grace period the VM is deleted. Inactive VMs are deleted after 30 days. `/credits` command and a per-chat credits page `/c/<token>`; an admin grant endpoint (payments next).
- Fixed: stopping a game used `pkill -f "npm start"`, which matched (and killed) its own shell, so the old game kept the port and a new game silently didn't start. It now uses `[n]pm` patterns and fails loudly if the port is still served. Found by the live test.
- Tests for metering, starter credit, the out-of-credit → pause → delete flow, top-ups during grace, and idle pausing.

## Game library: reuse templates, personalized per request (2026-12-13)

- Every fresh build that passes the checks is saved to a **library**: its code (tar.gz, no node_modules) plus its `game.config.json`.
- `game.config.json` holds everything a player notices: title, tagline, palette, emoji cast, all on-screen copy, and tuning (rounds, speeds, spawn rates…). The contract requires games to read it instead of hard-coding, and the platform check enforces it (the config is served, and the title isn't hard-coded in client files). Tab titles stay `<title> · Game Night`.
- `/play <idea>`: the Linq agent sees the library and either **re-themes** a saved game whose mechanic fits (new title, colors, characters, wording and tuning written for that person; no Codex build) or **builds** a new one, which then joins the library. Proposed configs are merged onto the template's own shape (`mergeConfig`), so a bad proposal can't break a game. A re-theme that fails its checks falls back to a fresh build; templates are retired after 3 failures.
- Re-themed sandboxes get no OpenAI key policy (no AI runs in them).
- Limits split: any game (20 per chat/day, 30 setting up at once) vs fresh Codex builds (5 per chat/day, 8 at once, 150/day). When the fresh limits are hit, the planner must re-theme.
- Admin: `GET/POST /api/admin/library` (Bearer `ADMIN_TOKEN`) and `pnpm seed:library` to build a starter set of 8 visual mechanics.
- Seeded live: all 8 built and saved (369k Codex tokens total, ~46k each). Every game must now work for 1–8 players (the selftest plays solo and with 3 bots), and seeds are designed for 4.
- Measured live re-themes: "pigeon" (solo) → "Pigeon Crumb Dash" from the dodge template, live in **70s** with ~6.1k tokens. "office holiday party chaos" (4 people) → "Cubicle Cookie Catch" from the catch template, live in **60s** with ~6.1k tokens. A fresh build is ~3.5–4.5 min and ~50k tokens.

## Cost guards for a public launch (2026-12-13)

- **Idle shutdown:** the starter's `/healthz` reports `connected` sockets (enforced by the platform check). The home server polls every live game each minute and shuts down games with nobody connected for 10 min (`GAME_IDLE_MS`). Abandoned games used to bill until the 4h limit.
- **Smaller, shorter games:** game sandboxes are 1 vCPU / 2 GB (were 2 / 4), and the max lifetime is 2h (was 4h). Luxor restores snapshots at their original size, so the builder snapshot is now taken at the game size. A measured build on the small size took 3.6 min, the same as before.
- **Spend limits:** per chat per day (5), concurrent builds (8), total per day (150), all configurable. Over a limit, the bot replies kindly instead of building. Scheduled game nights obey the global limits.
- **Cost tracking:** design and Codex token counts are stored per game (Codex output now goes to a log file; we read its tail so "tokens used" is never truncated). First measurement: ~2.7k design tokens, ~47.6k Codex tokens per game.
- Tests for the limits and the idle shutdown (fake game server).

## Visual-only games + real headcount (2026-12-13)

- Every built game is now visual and interactive (canvas: tap, drag, swipe, draw). A text-only game could be played in the chat directly, so it isn't built. The styles are **arcade** and **party** (draw-and-guess with tap choices, memory/spot-it races, reaction duels). Text-flavored requests get a visual version ("trivia about 90s movies" → an arcade game; "guess who wrote each line" → a drawing game).
- Player count = people in the chat, from Linq's participant list (`chats.retrieve` handles, minus the bot and anyone who left), unless the request names a number. It used to be `max(3, people seen talking)`, so 1:1 texts got 3-player designs. Solo games start immediately, with no lobby wait.
- Contract: 1–16 players sized to the chat; solo rules; the selftest uses the planned bot count (solo: 1 and 3). The platform presence check still uses 3 test players.
- Verified: all 5 real chats are 1:1 and count as 1. Live designer tests covered solo, explicit "for 4 people", 4- and 5-person groups. A real solo build ("Snowball Blitz") passed both gates on Luxor in 4.4 min.

## Arcade games (2026-12-13)

- Generated games were text-only because the build rules banned "twitch/physics/60fps" games and the designer only described social games. Compared with teammate jk118's `main` (single-file canvas games, single-player), that rule was too broad. Visual games are fine in a Luxor sandbox as long as players don't share a physics world in real time.
- New **ARCADE** style: a canvas mini-game everyone plays at once on their own phone (local 60fps), with score updates throttled to <=5/s, a server-run round clock, a live shared leaderboard, 3–5 rounds, and awards. **SOCIAL** stays as before. The designer picks the style from the request and alternates with the group's recent games.
- Contract: arcade UI rules (full-viewport canvas, touch-first, no scroll), server-side score clamping, and the selftest syntax-checks client JS.
- Verified live on Luxor: "Pigeon Fry Panic" (arcade) built, passed the selftest and the platform multiplayer check, and went live in 3.4 min; its client draws on a canvas with requestAnimationFrame and touch input.

## Docs rewrite (2026-12-13)

- README rewritten around using it (commands, timing, per-chat games), how it works (sequence diagram, the two agents, the three gates), setup (which accounts and keys, what each script does and costs), local dev, operations, privacy, and known limitations.
- Fixed: the stuck-build timer (20 min) could kill a healthy build that needed its repair pass (up to 24 min). It's now 30 min.

## Restart-safe builds (2026-12-13)

- Bug: deploying (which restarts the home server) killed in-flight builds, leaving games stuck in `designing`; `/play` then answered "still cooking" for up to 30 min. Found on a real tester's chat.
- On startup the server now resumes in-flight builds (cleaning up any half-built sandbox) so players still get their link, and apologizes for ones older than an hour.
- Builds stuck past 20 min are failed, cleaned up, and the chat is told to `/play` again (previously silent, after 30 min).
- OpenAI design call: 120s timeout, 1 retry.

## /stop and /new (2026-12-12)

- `/stop` (also "stop game", "end game") ends the current game in any state: mid-design (no sandbox is ever made), mid-build (the sandbox ID is reported as soon as it's created, so it's closed immediately and no link or failure message is posted), or live (the sandbox is terminated). `/new [idea]` (also "new game") stops the current game and starts a fresh one. Exact `STOP` remains Linq's opt-out keyword.
- Fixed: the Chat SDK's default `drop` concurrency discarded messages that arrived while a handler ran (e.g. `/stop` right after `/play`). It's now `queue`, and the skipped messages are replayed in order.
- Failed builds now also clean up their sandbox.

## Instant reply + build ETA (2026-12-12)

- `/play` gets an immediate reply before any AI work ("Got it! … ready in about N min"), measured at 0.6s locally (it used to wait for the 30–55s design step). The "ready" message now carries the title and tagline, so a game is still 3 messages.
- The ETA is the median of the last 10 successful builds (`build_started_at` → `ready_at`), clamped to 2–12 min and rounded up. It defaults to 4 min (measured live builds: 3.2–4.4 min). The `/g/:slug` progress page shows the time remaining.
- Scheduled game nights announce the build with the same ETA.
- Fixed: blank `.env` values (e.g. `INTERNAL_URL=`) overrode defaults (`??` → `||`); local `pnpm dev` ignores the deployed `PUBLIC_URL` and uses the local builder unless `DEV_GAME_BUILDER=luxor`.

## Multiplayer acceptance gate (2026-12-12)

- The build contract now pins a presence protocol: `hello` with an ack, and `state` to every socket with a `players` list of everyone seated, plus `you` and `hostId`.
- New platform-owned acceptance check, written into the sandbox at check time so the build agent can't edit it. 3 players with different tokens must each see all 3 names, and a wrong room key must be refused. One Codex repair pass on failure, otherwise no link is posted. Verified locally against a good starter (pass) and a deliberately broken one (fail), and live on Luxor ("Tinsel Tells", 3.2 min end to end).

## OpenAI + first live Luxor build (2026-12-12)

- Switched both agents to OpenAI: the Linq agent uses the Responses API with a zod/strict JSON schema (`LLM_MODEL`, default `gpt-5.5`; `LLM_BASE_URL` for OpenAI-compatible endpoints). The Luxor agent runs `codex exec` (Codex CLI 0.154.0 on Luxor's base image) with `CODEX_API_KEY=secrets://OPENAI_API_KEY` via Luxor transparent injection. Contract also written as AGENTS.md.
- First real end to end on Luxor: design 54s, Codex build ~3 min, self-test 23s, deploy ~1s. The live game was verified externally (health, page, keyed socket join, WebSocket upgrade through the preview URL).
- Home deployed to a sticky sandbox under systemd; Linq webhook registered. 1:1 texts work like group chats (`/play` or "play").

## Deploy tooling (2026-12-12)

- `pnpm deploy:home`: sticky Luxor home sandbox, uploads `git archive HEAD`, installs and builds, persistent preview URL as `PUBLIC_URL`, Linq webhook create/update with the signing secret captured into `.env`, systemd service, public health check, outbound reachability report.
- `pnpm luxor:check`, `pnpm snapshot:builder` (saves `ROOM_SNAPSHOT_ID`), `pnpm rooms:cleanup`; scripts read `.env`.
- `/api/health`; the webhook route loads the bot lazily so `next build` works without credentials.

## Generated games (2026-12-12)

- `/play [idea]` now invents a fresh game every time (replaces the fixed game list).
- **Linq agent**: Claude (`claude-opus-5-5`, structured JSON output, server-side refusal fallback) designs the game within the Luxor sandbox's limits, using only the /play text, group size and recent titles.
- **Luxor agent**: restores the builder snapshot, runs headless Claude Code against a build contract and starter kit, requires a bot-played self-test (one repair pass), starts the game, `exposePort`s it and returns the preview URL. Anthropic key via Luxor transparent secret injection only.
- Starter kit `apps/room/kit`; `scripts/build-builder-snapshot.ts`; `scripts/rooms-cleanup.ts`.
- Game statuses `designing` → `building` → `live`; `/g/:slug` shows build progress; stale builds fail after 30 min.
- Local dev builder keeps the fake-chat loop free and offline.

## M0: local end-to-end (2026-12-12)

- Starting code: unmodified `create-chat-sdk` 0.7.2 scaffold (`apps/home`), disclosed in README.
- pnpm monorepo: `apps/home`, `apps/room`, `packages/shared`.
- **Who Said It?** as a pure, tested state machine: lobby with 2–3 anonymous lines each, round-robin line order, server timers, correct-guess and fooled-voter scoring, funniest-line vote, awards (winner, most mysterious, most obvious, sharpest eye), host skip/kick, host hand-off, reconnect-safe seats.
- Room server: Socket.IO (polling first, then WebSocket), per-player seat tokens, join rate limits, room key, state persisted under `~` (never `/tmp`), results POSTed to home with a per-room bearer secret.
- Phone client: Preact + Vite, dark mode, big tap targets, iOS background/foreground reconnect.
- Home: Chat SDK + Linq adapter with a **SQLite state adapter** (replacing in-memory), `/play`, `/gamenight <when>` with 👍 tapback RSVPs, `/scores`, `/mute`, `/unmute`, `/cancel`, `/help`, natural phrasing for short messages, opt-out handling (Linq error 2024 + `override_optout` confirmation), link-free first message, link sent as its own part.
- `/g/:slug` stable links with Open Graph tags and generated preview image; results page + season leaderboard.
- Scheduler: launches scheduled game nights, expires rooms after 4h, nudges quiet groups (guard-railed).
- Fake chat at `/dev/chat` plus a local stand-in for the Linq API, so the real adapter, verification and SDK code paths run without a token.
- `pnpm dev`: one command, LAN URL + QR code.
