import { describe, expect, it } from "vitest";
import { parseCommand } from "./commands";
import { formatWhen, parseWhen } from "./when";

describe("parseCommand", () => {
  it("parses slash commands", () => {
    expect(parseCommand("/play")).toEqual({ type: "play", idea: null });
    expect(parseCommand("/play a bluffing game about our ski trip")).toEqual({ type: "play", idea: "a bluffing game about our ski trip" });
    expect(parseCommand("/gamenight fri 9pm")).toEqual({ type: "gamenight", when: "fri 9pm" });
    expect(parseCommand("/scores")).toEqual({ type: "scores" });
    expect(parseCommand("/MUTE")).toEqual({ type: "mute" });
    expect(parseCommand("/unmute")).toEqual({ type: "unmute" });
    expect(parseCommand("/help")).toEqual({ type: "help" });
    expect(parseCommand("/credits")).toEqual({ type: "credits" });
    expect(parseCommand("balance")).toEqual({ type: "credits" });
    expect(parseCommand("/whatever")).toBeNull();
    expect(parseCommand("/stop")).toEqual({ type: "stop" });
    expect(parseCommand("/new")).toEqual({ type: "new", idea: null });
    expect(parseCommand("/new spy game")).toEqual({ type: "new", idea: "spy game" });
    expect(parseCommand("stop the game")).toEqual({ type: "stop" });
    expect(parseCommand("new game")).toEqual({ type: "new", idea: null });
  });

  it("accepts short natural phrasing but ignores normal conversation", () => {
    expect(parseCommand("let's play!")?.type).toBe("play");
    expect(parseCommand("game night tomorrow 8pm")).toEqual({ type: "gamenight", when: "tomorrow 8pm" });
    expect(parseCommand("leaderboard")).toEqual({ type: "scores" });
    expect(parseCommand("we should play a game at some point this weekend if anyone is free")).toBeNull();
    expect(parseCommand("game night was fun")).toBeNull();
    expect(parseCommand("lol")).toBeNull();
    expect(parseCommand("help")).toEqual({ type: "help" });
    expect(parseCommand("Commands?")).toEqual({ type: "help" });
  });

  it("recognizes opt-outs the way Linq does", () => {
    expect(parseCommand("STOP")).toEqual({ type: "optout", keyword: true });
    expect(parseCommand("opt-out")).toEqual({ type: "optout", keyword: true });
    expect(parseCommand("Opt Out")).toEqual({ type: "optout", keyword: true });
    expect(parseCommand("stop")).toBeNull(); // keywords are case-sensitive
    expect(parseCommand("please stop messaging us")).toEqual({ type: "optout", keyword: false });
    expect(parseCommand("go away bot")).toEqual({ type: "optout", keyword: false });
    expect(parseCommand("stop it lol")).toBeNull();
    // Linq's opt-out keyword wins over the stop-game command.
    expect(parseCommand("STOP")).toEqual({ type: "optout", keyword: true });
  });
});

describe("parseWhen", () => {
  const tz = "America/Los_Angeles";
  // Wednesday 2026-12-16 10:00 PST = 18:00 UTC
  const now = Date.UTC(2026, 11, 16, 18, 0);

  const local = (ms: number | null) =>
    ms === null ? null : new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", minute: "2-digit", month: "short", day: "numeric" }).format(ms);

  it("handles weekdays, tonight, tomorrow and bare times", () => {
    expect(local(parseWhen("fri 9pm", now, tz))).toBe("Fri, Dec 18, 9:00 PM");
    expect(local(parseWhen("Friday at 9:30pm", now, tz))).toBe("Fri, Dec 18, 9:30 PM");
    expect(local(parseWhen("tonight 9", now, tz))).toBe("Wed, Dec 16, 9:00 PM");
    expect(local(parseWhen("tomorrow 8", now, tz))).toBe("Thu, Dec 17, 8:00 PM");
    expect(local(parseWhen("9pm", now, tz))).toBe("Wed, Dec 16, 9:00 PM");
    expect(local(parseWhen("9am", now, tz))).toBe("Thu, Dec 17, 9:00 AM"); // already past -> tomorrow
    expect(local(parseWhen("wed 9am", now, tz))).toBe("Wed, Dec 23, 9:00 AM"); // past today -> next week
    expect(local(parseWhen("saturday", now, tz))).toBe("Sat, Dec 19, 8:00 PM"); // default 8pm
    expect(local(parseWhen("dec 19 7:30pm", now, tz))).toBe("Sat, Dec 19, 7:30 PM");
  });

  it("handles relative times and rejects junk", () => {
    expect(parseWhen("in 2 hours", now, tz)).toBe(now + 2 * 3_600_000);
    expect(parseWhen("in 30 min", now, tz)).toBe(now + 30 * 60_000);
    expect(parseWhen("whenever", now, tz)).toBeNull();
    expect(parseWhen("today 9am", now, tz)).toBeNull();
    expect(parseWhen("25pm", now, tz)).toBeNull();
  });

  it("respects DST and the group's time zone", () => {
    // March 8 2026 is the US DST switch. 9pm PDT on Mar 9 = 04:00 UTC Mar 10.
    const beforeDst = Date.UTC(2026, 2, 6, 20, 0);
    expect(parseWhen("mon 9pm", beforeDst, tz)).toBe(Date.UTC(2026, 2, 10, 4, 0));
    expect(parseWhen("fri 9pm", now, "America/New_York")).toBe(Date.UTC(2026, 11, 19, 2, 0));
  });

  it("formats friendly times", () => {
    expect(formatWhen(Date.UTC(2026, 11, 17, 5, 0), tz, now)).toBe("tonight at 9:00 PM");
    expect(formatWhen(Date.UTC(2026, 11, 18, 4, 0), tz, now)).toBe("tomorrow at 8:00 PM");
    expect(formatWhen(Date.UTC(2026, 11, 19, 5, 0), tz, now)).toBe("Fri, Dec 18 at 9:00 PM");
  });
});
