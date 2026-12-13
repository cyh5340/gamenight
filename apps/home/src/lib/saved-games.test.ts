import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.PLAN_SAVED_GAMES = JSON.stringify({ free: 3, plus: 10 });
process.env.FREE_CREDITS_CENTS = "200";

const sent = vi.hoisted(() => [] as string[]);
const vm = vi.hoisted(() => ({ copies: [] as string[], pruned: [] as string[][], replays: [] as string[], deploys: 0, hasCopy: true }));
vi.mock("./messenger", () => ({
  sendText: async (_c: string, t: string) => (sent.push(t), { ok: true, messageId: "m" }),
  sendTextAndLink: async (_c: string, t: string) => (sent.push(t), { ok: true, messageId: "m" }),
  chatHeadcount: async () => 2,
}));
vi.mock("./chat-vm", () => ({
  saveGameCopy: async (_c: string, id: string) => (vm.copies.push(id), true),
  pruneGameCopies: async (_c: string, keep: string[]) => void vm.pruned.push(keep),
  stopChatGame: async () => {},
  pauseChatVm: async () => {},
  deleteChatVm: async () => {},
}));
vi.mock("./agents/luxor-agent", () => ({
  gameBuilder: async () => ({
    replaySaved: async (id: string, ctx: { onStarted?: (r: string, p: string) => void }) => {
      vm.replays.push(id);
      ctx.onStarted?.("vm1", "luxor");
      return vm.hasCopy ? { ref: "vm1", url: "https://game.example", provider: "luxor" } : null;
    },
    deployTemplate: async () => (vm.deploys++, { ref: "vm1", url: "https://game.example", provider: "luxor" }),
    destroy: async () => {},
  }),
}));

const { useMemoryDb, db } = await import("./db");
const saved = await import("./saved-games");
const { playSavedGame, getGame } = await import("./games");
const { parseCommand, parseBareNumber } = await import("./commands");

const NOW = 1_800_000_000_000;
beforeEach(() => {
  useMemoryDb();
  sent.length = vm.copies.length = vm.pruned.length = vm.replays.length = vm.deploys = 0;
  vm.hasCopy = true;
  db().prepare("INSERT INTO groups (id, created_at, vm_ref, vm_url, vm_state) VALUES ('chat', ?, 'vm1', 'https://game.example', 'running')").run(NOW);
});

const add = (title: string, at: number) =>
  saved.saveGame({ chatId: "chat", sourceGameId: `g-${title}`, title, tagline: "t", templateId: "lib_catch", configJson: "{}", artQueries: null }, at);

describe("a chat's saved games", () => {
  it("limit comes from the plan, and a per-chat override wins", () => {
    expect(saved.savedGamesLimit({ plan: "free", saved_games_limit: null })).toBe(3);
    expect(saved.savedGamesLimit({ plan: "plus", saved_games_limit: null })).toBe(10);
    expect(saved.savedGamesLimit({ plan: "plus", saved_games_limit: 1 })).toBe(1);
    expect(saved.savedGamesLimit({ plan: "unknown", saved_games_limit: null })).toBe(3);
  });

  it("when full, the least recently played game makes room", () => {
    add("A", NOW);
    add("B", NOW + 1);
    add("C", NOW + 2);
    saved.markReplayed(saved.listSavedGames("chat").find((g) => g.title === "A")!.id, NOW + 3); // A played again: now newest
    const r = add("D", NOW + 4);
    expect(r.evicted.map((e) => e.title)).toEqual(["B"]);
    expect(saved.listSavedGames("chat").map((g) => g.title)).toEqual(["D", "A", "C"]);
  });

  it("a limit of 0 keeps nothing", () => {
    db().prepare("UPDATE groups SET saved_games_limit = 0 WHERE id = 'chat'").run();
    expect(add("A", NOW).id).toBeNull();
    expect(saved.listSavedGames("chat")).toEqual([]);
  });

  it("/games lists them numbered, newest first, and opens the pick window", () => {
    add("Pigeon Bread Heist", NOW - 3 * 3600_000);
    add("Spooky Snake", NOW - 60_000);
    const text = saved.savedGamesText("chat", NOW);
    expect(text).toContain("(2 of 3 saved)");
    expect(text).toMatch(/1\. Spooky Snake .*\n2\. Pigeon Bread Heist/);
    expect(db().prepare("SELECT games_menu_at FROM groups").get()).toEqual({ games_menu_at: NOW });
    expect(saved.forgetSavedGame("chat", 1)?.title).toBe("Spooky Snake");
    expect(saved.listSavedGames("chat").map((g) => g.title)).toEqual(["Pigeon Bread Heist"]);
  });
});

describe("commands", () => {
  it("parses /games, picks and forgets", () => {
    expect(parseCommand("/games")).toEqual({ type: "games" });
    expect(parseCommand("my games")).toEqual({ type: "games" });
    expect(parseCommand("/play 2")).toEqual({ type: "pick", n: 2 });
    expect(parseCommand("/play #3")).toEqual({ type: "pick", n: 3 });
    expect(parseCommand("/play 2 player snake")).toEqual({ type: "play", idea: "2 player snake" });
    expect(parseCommand("/forget 2")).toEqual({ type: "forget", n: 2 });
    expect(parseBareNumber("2")).toBe(2);
    expect(parseBareNumber("#2!")).toBe(2);
    expect(parseBareNumber("2 more minutes")).toBeNull();
  });
});

describe("replaying a saved game", () => {
  it("starts it from the VM copy, live in the chat, counted as played", async () => {
    add("Pigeon Bread Heist", NOW);
    await playSavedGame("chat", 1);
    await vi.waitFor(() => expect(sent.some((t) => t.includes("is back!"))).toBe(true));
    expect(vm.replays).toHaveLength(1);
    expect(vm.deploys).toBe(0);
    const g = db().prepare("SELECT * FROM games WHERE mode = 'saved'").get() as { id: string };
    expect(getGame(g.id)).toMatchObject({ status: "live", room_url: "https://game.example" });
    expect(saved.listSavedGames("chat")[0]!.plays).toBe(2);
  });

  it("rebuilds from the library game when the VM copy is gone", async () => {
    vm.hasCopy = false;
    db()
      .prepare("INSERT INTO templates (id, title, style, mechanic, default_config, archive_path, created_at) VALUES ('lib_catch', 'Catch', 'arcade', 'catch', '{}', '/x', 0)")
      .run();
    add("Pigeon Bread Heist", NOW);
    await playSavedGame("chat", 1);
    await vi.waitFor(() => expect(sent.some((t) => t.includes("is back!"))).toBe(true));
    expect(vm.deploys).toBe(1);
  });

  it("says so when the number isn't on the list", async () => {
    add("A", NOW);
    await playSavedGame("chat", 4);
    expect(sent.at(-1)).toContain("There's no #4");
  });
});
