import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.HASH_SECRET = "test-hash-secret";
process.env.GROUP_MAX_INVITES = "3";
process.env.GROUP_STARTS_PER_DAY = "2";

const out = vi.hoisted(() => ({ sent: [] as { chat: string; text: string }[], creates: [] as { from: string; to: string[]; text: string }[], result: { ok: true, chatId: "new-group" } as Record<string, unknown> }));
vi.mock("./messenger", () => ({
  sendText: async (chat: string, text: string) => (out.sent.push({ chat, text }), { ok: true, messageId: "m" }),
  dmParticipants: async () => ({ me: "+16507096240", them: "+15550000001" }),
  createGroupChat: async (from: string, to: string[], text: string) => (out.creates.push({ from, to, text }), out.result),
}));

const { useMemoryDb, db } = await import("./db");
const { parsePhoneNumbers, groupWelcome, startGroupFromDm } = await import("./group-starts");
const { parseCommand } = await import("./commands");

beforeEach(() => {
  useMemoryDb();
  out.sent.length = out.creates.length = 0;
  out.result = { ok: true, chatId: "new-group" };
});

describe("phone numbers after /group", () => {
  it("reads the usual ways people type US and international numbers", () => {
    expect(parsePhoneNumbers("555-123-4567, (555) 987 6543 and +44 7700 900123; 1 555 222 3333")).toEqual({
      numbers: ["+15551234567", "+15559876543", "+447700900123", "+15552223333"],
      invalid: [],
    });
  });
  it("drops duplicates and reports things that aren't numbers", () => {
    expect(parsePhoneNumbers("5551234567, 555-123-4567, bob, 12345")).toEqual({ numbers: ["+15551234567"], invalid: ["bob", "12345"] });
  });
});

describe("the first message in the new group", () => {
  it("has no link (Linq rejects that), says who started it, and how to stop", () => {
    const text = groupWelcome("+15550000001");
    expect(text).not.toMatch(/https?:|www\.|\.\w{2,}\//);
    expect(text).toContain("…0001");
    expect(text).toContain("STOP");
  });
});

describe("/group from a 1:1 chat", () => {
  it("starts a group from our line with the requester and their friends", async () => {
    await startGroupFromDm("dm", "555-123-4567, 555-987-6543");
    expect(out.creates).toEqual([{ from: "+16507096240", to: ["+15550000001", "+15551234567", "+15559876543"], text: groupWelcome("+15550000001") }]);
    expect(db().prepare("SELECT intro_sent FROM groups WHERE id = 'new-group'").get()).toEqual({ intro_sent: 1 });
    expect(out.sent.at(-1)!.text).toContain("Started a group with you and 2 friends");
    // Only a keyed hash of who asked is kept, never the number.
    const row = db().prepare("SELECT requester FROM group_starts").get() as { requester: string };
    expect(row.requester).not.toContain("555");
  });

  it("ignores the requester's and the bot's own numbers", async () => {
    await startGroupFromDm("dm", "+15550000001, +16507096240");
    expect(out.creates).toHaveLength(0);
    expect(out.sent.at(-1)!.text).toContain("at least one friend");
  });

  it("caps friends per group and groups per person per day", async () => {
    await startGroupFromDm("dm", "5551110001, 5551110002, 5551110003, 5551110004");
    expect(out.sent.at(-1)!.text).toContain("up to 3 friends");
    await startGroupFromDm("dm", "5551110001");
    await startGroupFromDm("dm", "5551110002");
    await startGroupFromDm("dm", "5551110003");
    expect(out.creates).toHaveLength(2);
    expect(out.sent.at(-1)!.text).toContain("daily max");
  });

  it("explains Linq's sandbox rule, and failed attempts don't use up the daily limit", async () => {
    out.result = { ok: false, reason: "not_allowed" };
    for (let i = 0; i < 3; i++) await startGroupFromDm("dm", "5715550123");
    expect(out.sent.at(-1)!.text).toContain('text "hi" to this number');
    out.result = { ok: true, chatId: "new-group" };
    await startGroupFromDm("dm", "5715550123");
    expect(out.sent.at(-1)!.text).toContain("Started a group");
  });

  it("never overrides an opt-out", async () => {
    out.result = { ok: false, reason: "opted_out" };
    await startGroupFromDm("dm", "5551234567");
    expect(out.sent.at(-1)!.text).toContain("asked not to get texts");
  });

  it("explains how when there are no numbers", async () => {
    await startGroupFromDm("dm", "");
    expect(out.sent.at(-1)!.text).toContain("/group 555-123-4567");
  });
});

describe("command", () => {
  it("parses /group with its numbers", () => {
    expect(parseCommand("/group 555-123-4567, 555-987-6543")).toEqual({ type: "group", raw: "555-123-4567, 555-987-6543" });
  });
});
