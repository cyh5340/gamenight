# Changelog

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
