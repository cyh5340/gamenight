import { beforeEach, describe, expect, it } from "vitest";

process.env.FREE_CREDITS_CENTS = "200";
process.env.PRICE_RUNNING_PER_HOUR_CENTS = "12";
process.env.PRICE_PAUSED_PER_DAY_CENTS = "5";
process.env.PRICE_RETHEME_CENTS = "5";
process.env.PRICE_FRESH_BUILD_CENTS = "50";

const { useMemoryDb, db } = await import("./db");
const c = await import("./credits");

const NOW = 1_800_000_000_000;
const HOUR = 3600_000;

beforeEach(() => {
  useMemoryDb();
  db().prepare("INSERT INTO groups (id, created_at) VALUES ('chat', ?)").run(NOW);
});

const setVm = (state: string, meteredAt: number) =>
  db().prepare("UPDATE groups SET vm_state = ?, vm_metered_at = ? WHERE id = 'chat'").run(state, meteredAt);

describe("credits", () => {
  it("grants starter credit exactly once and makes a credits-page token", () => {
    const g = c.ensureCreditAccount("chat", NOW);
    c.ensureCreditAccount("chat", NOW);
    expect(c.balance("chat")).toBe(c.centsToMc(200));
    expect(g.pay_token).toMatch(/^[\w-]{16}$/);
    expect(c.formatCredits(c.balance("chat"))).toBe("$2.00");
  });

  it("meters running time at the hourly rate and paused time at the daily rate", () => {
    c.ensureCreditAccount("chat", NOW);
    setVm("running", NOW);
    expect(c.meterVm("chat", NOW + 30 * 60_000)).toBe(c.centsToMc(6)); // half an hour at 12c/h
    db().prepare("UPDATE groups SET vm_state = 'paused' WHERE id = 'chat'").run();
    expect(c.meterVm("chat", NOW + 30 * 60_000 + 24 * HOUR)).toBe(c.centsToMc(5)); // a day paused
    expect(c.formatCredits(c.balance("chat"))).toBe("$1.89");
    const kinds = c.recentCreditEvents("chat").map((e) => e.kind);
    expect(kinds).toEqual(["vm_paused", "vm_running", "grant"]);
  });

  it("charges nothing for a VM that doesn't exist and never double-charges a period", () => {
    c.ensureCreditAccount("chat", NOW);
    expect(c.meterVm("chat", NOW + HOUR)).toBe(0); // vm_state none
    setVm("running", NOW);
    c.meterVm("chat", NOW + HOUR);
    expect(c.meterVm("chat", NOW + HOUR)).toBe(0);
    expect(c.balance("chat")).toBe(c.centsToMc(200 - 12));
  });

  it("knows what a chat can afford", () => {
    c.ensureCreditAccount("chat", NOW);
    expect(c.creditCheck("chat")).toMatchObject({ canPlay: true, canBuildFresh: true });
    c.applyCredit("chat", "adjust", -c.centsToMc(160));
    expect(c.creditCheck("chat")).toMatchObject({ canPlay: true, canBuildFresh: false }); // 40c left
    c.applyCredit("chat", "adjust", -c.centsToMc(38));
    expect(c.creditCheck("chat")).toMatchObject({ canPlay: false, canBuildFresh: false }); // 2c left
  });

  it("a top-up above zero clears the out-of-credit clock and notices", () => {
    c.ensureCreditAccount("chat", NOW);
    c.applyCredit("chat", "adjust", -c.centsToMc(250));
    db().prepare("UPDATE groups SET out_of_credit_at = ?, credit_notice = 'empty' WHERE id = 'chat'").run(NOW);
    c.applyCredit("chat", "topup", c.centsToMc(100), "manual");
    const g = db().prepare("SELECT out_of_credit_at, credit_notice FROM groups WHERE id = 'chat'").get() as Record<string, unknown>;
    expect(g).toEqual({ out_of_credit_at: null, credit_notice: null });
    expect(c.formatCredits(c.balance("chat"))).toBe("$0.50");
  });
});
