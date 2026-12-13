import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.HASH_SECRET = "test-hash-secret";
process.env.GROUP_MAX_INVITES = "3";
process.env.GROUP_STARTS_PER_DAY = "2";

const out = vi.hoisted(() => ({ sent: [] as { chat: string; text: string }[], creates: [] as { from: string; to: string[]; text: string }[], result: { ok: true, chatId: "new-group" } as Record<string, unknown> }));
vi.mock("./messenger", () => ({
  sendText: async (chat: string, text: string) => (out.sent.push({ chat, text }), { ok: true, messageId: "m" }),
  dmParticipants: async (chat: string) => ({ me: "+16507096240", them: ({ dm: "+15550000001", "dm-sam": "+15550000002", "dm-ana": "+15550000003" } as Record<string, string>)[chat] ?? "+15550000009" }),
  createGroupChat: async (from: string, to: string[], text: string) => (out.creates.push({ from, to, text }), out.result),
}));

const { useMemoryDb, db } = await import("./db");
const { parsePhoneNumbers, groupWelcome, startGroupFromDm, openParty, joinParty, goParty, normalizeCode, isActiveCode } = await import("./group-starts");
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
    expect(out.sent.at(-1)!.text).toContain("send /group (no numbers) to get a code");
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

describe("group codes: friends opt in by texting the bot", () => {
  const codeFrom = (text: string) => /group code is (\w+)/.exec(text)![1]!;

  it("host gets a code, friends join, /group go starts one group with everyone", async () => {
    await openParty("dm", 1000);
    const code = codeFrom(out.sent.at(-1)!.text);
    expect(out.sent.at(-1)!.text).toContain(`text "join ${code}" to (650) 709-6240`);
    await joinParty("dm-sam", `join ${code}`, 2000);
    expect(out.sent.find((m) => m.chat === "dm-sam")!.text).toContain("You're in");
    expect(out.sent.at(-1)).toEqual({ chat: "dm", text: expect.stringContaining("…0002 joined") });
    await joinParty("dm-ana", code.toLowerCase(), 3000);
    await goParty("dm", 4000);
    expect(out.creates).toEqual([{ from: "+16507096240", to: ["+15550000001", "+15550000002", "+15550000003"], text: groupWelcome("+15550000001") }]);
    expect(out.sent.at(-1)!.text).toContain("Started your group with 2 friends");
    // Used up: the code can't be joined again.
    expect(isActiveCode(code, 5000)).toBe(false);
    // Only chat ids are stored for members, never their numbers.
    expect(JSON.stringify(db().prepare("SELECT * FROM party_members").all())).not.toContain("555");
  });

  it("handles unknown or expired codes, self-joins and going with nobody", async () => {
    await openParty("dm", 1000);
    const code = codeFrom(out.sent.at(-1)!.text);
    await joinParty("dm", code, 1500);
    expect(out.sent.at(-1)!.text).toContain("your own code");
    await goParty("dm", 1600);
    expect(out.sent.at(-1)!.text).toContain("Nobody has joined");
    await joinParty("dm-sam", code, 1000 + 3 * 3600_000);
    expect(out.sent.at(-1)!.text).toContain("don't have an active group");
  });

  it("reads codes the way people type them", () => {
    expect(normalizeCode("taco42")).toBe("TACO42");
    expect(normalizeCode("join Taco 42!")).toBe("TACO42");
    expect(normalizeCode("/join TACO42")).toBe("TACO42");
    expect(normalizeCode("see you at 42")).toBeNull();
  });
});
