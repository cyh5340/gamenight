// Bot players for smoke and load tests.
//   pnpm --filter @gamenight/room sim -- --url http://localhost:8080 --players 4 [--key K] [--rooms url1,url2]
// Each bot joins, writes lines, votes randomly, and exits when the game reaches results.

import { io, type Socket } from "socket.io-client";
import type { ClientToServer, ServerToClient, WsiView } from "@gamenight/shared";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1] ?? "");
const urls = (args.get("rooms") ?? args.get("url") ?? "http://localhost:8080").split(",");
const perRoom = Number(args.get("players") ?? 4);
const key = args.get("key") ?? "";
const transports = (args.get("transports") ?? "polling,websocket").split(",") as ("polling" | "websocket")[];

const LINES = [
  "I re-gift everything", "Fruitcake slaps", "I still believe in Santa", "Eggnog is a crime",
  "I cried at a car commercial", "I've never seen Home Alone", "Tinsel is a lifestyle",
  "I peeked at my presents", "Cranberry sauce from the can only", "Ugly sweaters are fashion",
];

type S = Socket<ServerToClient, ClientToServer>;
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]!;
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function bot(url: string, i: number, isHost: boolean): Promise<{ ok: boolean; ms: number }> {
  return new Promise((resolve) => {
    const started = Date.now();
    const token = `simtoken-${url}-${i}-${Math.random().toString(36).slice(2)}`;
    const socket: S = io(url, { auth: { k: key }, transports, forceNew: true });
    let wrote = false;
    let lastKey = "";
    const done = (ok: boolean) => {
      socket.close();
      resolve({ ok, ms: Date.now() - started });
    };
    const timeout = setTimeout(() => done(false), 10 * 60_000);
    socket.on("connect", () => socket.emit("hello", { token, name: `Bot ${i + 1}` }, () => {}));
    socket.on("connect_error", (e) => console.warn(`[bot ${i}] connect_error ${e.message}`));
    socket.on("state", async ({ view: v }) => {
      const view = v as WsiView;
      if (!view.you) return;
      const stateKey = `${view.phase}:${view.round?.index ?? ""}`;
      if (view.phase === "lobby" && !wrote) {
        wrote = true;
        for (let n = 0; n < 2; n++) {
          await delay(100 + Math.random() * 400);
          socket.emit("action", { type: "submitLine", text: `${pick(LINES)} #${i}.${n}` }, () => {});
        }
      }
      if (view.phase === "lobby" && isHost && view.canStart && view.players.length >= perRoom) {
        socket.emit("action", { type: "start" }, () => {});
      }
      if (stateKey === lastKey) return;
      if (view.phase === "vote" && view.round && !view.round.isYourLine && !view.round.yourVote) {
        lastKey = stateKey;
        await delay(300 + Math.random() * 1500);
        socket.emit("action", { type: "vote", suspectId: pick(view.round.suspects).id }, () => {});
      }
      if (view.phase === "funniest" && view.funniest && !view.funniest.yourVote) {
        lastKey = stateKey;
        const options = view.funniest.lines.filter((l) => !l.mine);
        await delay(300 + Math.random() * 1000);
        if (options.length) socket.emit("action", { type: "voteFunniest", lineId: pick(options).id }, () => {});
      }
      if (view.phase === "results") {
        clearTimeout(timeout);
        if (isHost) console.log(`[${url}] winner: ${view.summary?.awards[0]?.name ?? "?"}`);
        done(true);
      }
    });
  });
}

const t0 = Date.now();
const runs = urls.flatMap((url) => Array.from({ length: perRoom }, (_, i) => delay(i * 150).then(() => bot(url, i, i === 0))));
const results = await Promise.all(runs);
const ok = results.filter((r) => r.ok).length;
console.log(`${ok}/${results.length} bots finished in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(ok === results.length ? 0 : 1);
