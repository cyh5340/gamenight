// One Luxor VM per chat. Created on the chat's first game, it hosts every game that chat
// plays (one at a time, on one port, so the chat keeps one URL). Paused when nobody's
// playing (compute stops billing; memory, disk and the running game are kept), resumed in
// ~2s when someone opens a link, deleted when the chat runs out of credit or goes inactive.
//
// Measured on Luxor (2026-12-13): pause 2.5s; resume 0.8s + ~1.3s until the game answers;
// same process and same preview URL after resume.

import { config } from "./config";
import { db, type GroupRow } from "./db";
import { meterVm } from "./credits";
import { GAME_PORT } from "./agents/contract";
import { currentSnapshotId } from "./image";

type Sandbox = InstanceType<typeof import("@luxorai/sandbox").LuxorSandbox>;
export type ChatSession = Awaited<ReturnType<Sandbox["createAndWait"]>>;

let sandbox: Sandbox | null = null;
async function luxor(): Promise<Sandbox> {
  const { LuxorSandbox } = await import("@luxorai/sandbox");
  sandbox ??= new LuxorSandbox();
  return sandbox;
}

function group(chatId: string): GroupRow {
  return db().prepare("SELECT * FROM groups WHERE id = ?").get(chatId) as unknown as GroupRow;
}

function setVm(chatId: string, fields: Partial<Pick<GroupRow, "vm_ref" | "vm_url" | "vm_state" | "vm_metered_at" | "vm_last_active_at">>): void {
  const keys = Object.keys(fields);
  db()
    .prepare(`UPDATE groups SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`)
    .run(...(Object.values(fields) as (string | number | null)[]), chatId);
}

/** One VM operation per chat at a time (two people opening the link at once resume once). */
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(chatId: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(chatId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(chatId, next);
  void next.finally(() => {
    if (locks.get(chatId) === next) locks.delete(chatId);
  });
  return next;
}

/** The chat's VM, running: resumed if paused, created if it doesn't exist (or vanished). */
export function getOrCreateChatVm(chatId: string): Promise<{ session: ChatSession; url: string }> {
  return withLock(chatId, async () => {
    const g = group(chatId);
    const now = Date.now();
    if (g.vm_ref && g.vm_url && (g.vm_state === "running" || g.vm_state === "paused")) {
      try {
        const session = await (await luxor()).get(g.vm_ref);
        await session.refresh();
        if (session.state === "PAUSED") {
          meterVm(chatId, now);
          await session.resume();
        }
        if (session.state !== "TERMINATED" && session.state !== "TERMINATING") {
          setVm(chatId, { vm_state: "running", vm_metered_at: g.vm_state === "paused" ? now : (g.vm_metered_at ?? now), vm_last_active_at: now });
          return { session, url: g.vm_url };
        }
      } catch (e) {
        console.warn(`[chat-vm] ${chatId}: VM ${g.vm_ref} is gone, making a new one`, (e as Error).message);
      }
      meterVm(chatId, now);
      setVm(chatId, { vm_state: "deleted", vm_ref: null, vm_url: null });
    }

    // The newest image: every library game is already inside it.
    const snapshotId = currentSnapshotId();
    const session = await (await luxor()).createAndWait({
      name: `gamenight-chat-${chatId.slice(0, 8)}`,
      snapshotId,
      // Sticky: no lifetime timeout. We pause it when idle and delete it ourselves.
      sticky: true,
      cpuCores: config.gameCpu,
      memoryMb: config.gameMemoryMb,
      tags: ["gamenight", "chat"],
      metadata: { chatId },
      // Fresh builds run Codex in here: the VM only ever sees secrets://OPENAI_API_KEY and
      // Luxor swaps in the real key outside the VM, only for api.openai.com.
      secretPolicies: [process.env.LUXOR_SECRET_POLICY || "openai"],
    });
    // Exposed once; the URL survives game swaps and pause/resume.
    const url = (await session.exposePort(GAME_PORT)).previewUrl.replace(/\/$/, "");
    setVm(chatId, { vm_ref: session.id, vm_url: url, vm_state: "running", vm_metered_at: now, vm_last_active_at: now });
    console.log(`[chat-vm] ${chatId}: created VM ${session.id}`);
    return { session, url };
  });
}

/** Wake a paused chat VM (e.g. someone opened the game link). Returns its URL, or null if it has none. */
export function resumeChatVm(chatId: string): Promise<string | null> {
  return withLock(chatId, async () => {
    const g = group(chatId);
    if (!g.vm_ref || !g.vm_url) return null;
    const now = Date.now();
    if (g.vm_state === "paused") {
      meterVm(chatId, now);
      const session = await (await luxor()).get(g.vm_ref);
      await session.resume();
      setVm(chatId, { vm_state: "running", vm_metered_at: now });
      console.log(`[chat-vm] ${chatId}: resumed`);
    }
    setVm(chatId, { vm_last_active_at: now });
    return g.vm_state === "paused" || g.vm_state === "running" ? g.vm_url : null;
  });
}

export function pauseChatVm(chatId: string): Promise<void> {
  return withLock(chatId, async () => {
    const g = group(chatId);
    if (g.vm_state !== "running" || !g.vm_ref) return;
    const now = Date.now();
    meterVm(chatId, now);
    const session = await (await luxor()).get(g.vm_ref);
    await session.pause();
    setVm(chatId, { vm_state: "paused", vm_metered_at: now });
    console.log(`[chat-vm] ${chatId}: paused`);
  });
}

export function deleteChatVm(chatId: string): Promise<void> {
  return withLock(chatId, async () => {
    const g = group(chatId);
    if (!g.vm_ref || g.vm_state === "deleted" || g.vm_state === "none") return;
    meterVm(chatId, Date.now());
    try {
      const session = await (await luxor()).get(g.vm_ref);
      await session.close(); // also deletes its preview URL
    } catch (e) {
      console.warn(`[chat-vm] ${chatId}: delete`, (e as Error).message);
    }
    setVm(chatId, { vm_state: "deleted", vm_ref: null, vm_url: null });
    console.log(`[chat-vm] ${chatId}: deleted`);
  });
}

/** Stop whatever game the chat VM is serving (the VM itself keeps running). */
export async function stopGameInVm(session: ChatSession): Promise<void> {
  const res = await session.exec("bash", {
    // "[n]pm" so pkill can't match (and kill) this very shell, whose command line contains the pattern.
    // Fails loudly if the port is still answering, so a new game never "starts" on top of the old one.
    args: ["-lc", `pkill -f "[n]pm start" ; pkill -f "[n]ode server.js" ; for i in $(seq 1 40); do curl -sf localhost:${GAME_PORT}/healthz >/dev/null || exit 0; sleep 0.25; done; echo "old game still running on :${GAME_PORT}" >&2; exit 1`],
    timeoutMs: 20_000,
  });
  if (res.exitCode !== 0) throw new Error(`couldn't stop the chat's current game (exit ${res.exitCode})`);
}

/** Stop the chat's current game if its VM is running (paused VMs are left alone). */
export async function stopChatGame(chatId: string): Promise<void> {
  const g = group(chatId);
  if (g.vm_state !== "running" || !g.vm_ref) return;
  try {
    await stopGameInVm(await (await luxor()).get(g.vm_ref));
  } catch (e) {
    console.warn(`[chat-vm] ${chatId}: stop game`, (e as Error).message);
  }
}

// ---- saved games: playable copies kept on the chat VM's disk -------------------------------

export const SAVED_DIR = "/home/tenki/saved";

/** Keep a copy of the game the VM is serving right now, for replaying it from /games. */
export async function saveGameCopy(chatId: string, savedId: string): Promise<boolean> {
  const g = group(chatId);
  if (g.vm_state !== "running" || !g.vm_ref || !/^[\w-]+$/.test(savedId)) return false;
  const session = await (await luxor()).get(g.vm_ref);
  const res = await session.exec("bash", {
    args: ["-lc", `mkdir -p ${SAVED_DIR} && rm -rf ${SAVED_DIR}/${savedId} && cp -a /home/tenki/game ${SAVED_DIR}/${savedId} && rm -f ${SAVED_DIR}/${savedId}/server.log ${SAVED_DIR}/${savedId}/state.json`],
    timeoutMs: 60_000,
  });
  return res.exitCode === 0;
}

/**
 * Keep exactly these saved copies on the chat VM's disk (anything else was forgotten or
 * evicted, possibly while the VM was paused). The VM must be running.
 */
export async function pruneGameCopies(chatId: string, keepIds: string[]): Promise<void> {
  const g = group(chatId);
  if (g.vm_state !== "running" || !g.vm_ref) return;
  const keep = keepIds.filter((id) => /^[\w-]+$/.test(id));
  const session = await (await luxor()).get(g.vm_ref);
  await session
    .exec("bash", { args: ["-lc", `cd ${SAVED_DIR} 2>/dev/null || exit 0; for d in *; do case " ${keep.join(" ")} " in *" $d "*) ;; *) rm -rf -- "$d" ;; esac; done`], timeoutMs: 30_000 })
    .catch(() => {});
}
