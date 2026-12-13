import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.FREE_CREDITS_CENTS = "200";
process.env.PRICE_RUNNING_PER_HOUR_CENTS = "12";
process.env.PRICE_PAUSED_PER_DAY_CENTS = "5";
process.env.CREDIT_GRACE_DAYS = "3";
process.env.GAME_IDLE_MS = String(10 * 60_000);

// Fake the outside world: Luxor VM operations and Linq messages.
const vm = vi.hoisted(() => ({ paused: [] as string[], deleted: [] as string[], stopped: [] as string[] }));
const sent = vi.hoisted(() => [] as string[]);
vi.mock("./chat-vm", () => ({
  pauseChatVm: async (id: string) => {
    vm.paused.push(id);
    const { db } = await import("./db");
    db().prepare("UPDATE groups SET vm_state = 'paused' WHERE id = ?").run(id);
  },
  deleteChatVm: async (id: string) => {
    vm.deleted.push(id);
    const { db } = await import("./db");
    db().prepare("UPDATE groups SET vm_state = 'deleted', vm_ref = NULL, vm_url = NULL WHERE id = ?").run(id);
  },
  stopChatGame: async (id: string) => void vm.stopped.push(id),
}));
vi.mock("./messenger", () => ({
  sendText: async (_chat: string, text: string) => (sent.push(text), { ok: true, messageId: "m" }),
  sendTextAndLink: async (_chat: string, text: string) => (sent.push(text), { ok: true, messageId: "m" }),
  chatHeadcount: async () => 1,
}));

const { useMemoryDb, db } = await import("./db");
const { pauseIdleChatVms, settleCredits } = await import("./games");
const credits = await import("./credits");

const NOW = 1_800_000_000_000;
const DAY = 24 * 3600_000;

let server: Server;
let connected = 0;
let url = "";
beforeAll(async () => {
  server = createServer((_req, res) => res.end(JSON.stringify({ ok: true, connected })));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

beforeEach(() => {
  useMemoryDb();
  vm.paused.length = vm.deleted.length = vm.stopped.length = sent.length = 0;
  db()
    .prepare("INSERT INTO groups (id, created_at, vm_ref, vm_url, vm_state, vm_metered_at, vm_last_active_at) VALUES ('chat', ?, 'vm1', ?, 'running', ?, ?)")
    .run(NOW, url, NOW, NOW);
  credits.ensureCreditAccount("chat", NOW);
});

const chat = () => db().prepare("SELECT * FROM groups WHERE id = 'chat'").get() as Record<string, number | string | null>;

describe("pausing idle chat VMs", () => {
  it("keeps a VM running while someone is connected", async () => {
    connected = 2;
    await pauseIdleChatVms(NOW + 30 * 60_000);
    expect(vm.paused).toEqual([]);
    expect(chat().vm_last_active_at).toBe(NOW + 30 * 60_000);
  });

  it("pauses after the idle window, not before", async () => {
    connected = 0;
    await pauseIdleChatVms(NOW + 5 * 60_000);
    expect(vm.paused).toEqual([]);
    await pauseIdleChatVms(NOW + 11 * 60_000);
    expect(vm.paused).toEqual(["chat"]);
  });

  it("never pauses while a game is being set up in that chat", async () => {
    connected = 0;
    db().prepare("INSERT INTO games (id, slug, group_id, kind, status, created_at) VALUES ('g', 's', 'chat', 'generated', 'building', ?)").run(NOW);
    await pauseIdleChatVms(NOW + 60 * 60_000);
    expect(vm.paused).toEqual([]);
  });
});

describe("settling credits", () => {
  it("charges running time and warns once when credit gets low", async () => {
    await settleCredits(NOW + 13 * 3600_000); // 13h at 12c/h = $1.56 of $2.00 -> 44c left (< 50c)
    expect(credits.formatCredits(credits.balance("chat"))).toBe("$0.44");
    expect(sent.filter((t) => t.includes("Heads up"))).toHaveLength(1);
    await settleCredits(NOW + 13 * 3600_000 + 60_000);
    expect(sent.filter((t) => t.includes("Heads up"))).toHaveLength(1);
  });

  it("at zero: ends the live game, pauses the VM, tells the chat once", async () => {
    db().prepare("INSERT INTO games (id, slug, group_id, kind, status, created_at) VALUES ('g', 's', 'chat', 'generated', 'live', ?)").run(NOW);
    await settleCredits(NOW + 20 * 3600_000); // $2.40 of running > $2.00
    expect(chat().out_of_credit_at).toBe(NOW + 20 * 3600_000);
    expect((db().prepare("SELECT status, error FROM games WHERE id = 'g'").get() as Record<string, string>)).toEqual({ status: "expired", error: "out of credit" });
    expect(vm.stopped).toEqual(["chat"]);
    expect(vm.paused).toEqual(["chat"]);
    expect(sent.filter((t) => t.includes("out of Game Night credit"))).toHaveLength(1);
    expect(vm.deleted).toEqual([]);
  });

  it("deletes the VM only after the grace period at zero", async () => {
    await settleCredits(NOW + 20 * 3600_000);
    await settleCredits(NOW + 20 * 3600_000 + 2 * DAY);
    expect(vm.deleted).toEqual([]);
    await settleCredits(NOW + 20 * 3600_000 + 3 * DAY + 60_000);
    expect(vm.deleted).toEqual(["chat"]);
    expect(sent.some((t) => t.includes("saved games were cleared"))).toBe(true);
  });

  it("a top-up during the grace period saves the VM", async () => {
    await settleCredits(NOW + 20 * 3600_000);
    credits.applyCredit("chat", "topup", credits.centsToMc(500), "friend paid");
    await settleCredits(NOW + 20 * 3600_000 + 4 * DAY);
    expect(vm.deleted).toEqual([]);
    expect(chat().out_of_credit_at).toBeNull();
  });
});
