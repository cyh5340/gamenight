import { describe, expect, it } from "vitest";
import { formatResults } from "../format.js";
import {
  createWhoSaidIt,
  reduceWhoSaidIt,
  tickWhoSaidIt,
  viewWhoSaidIt,
  WSI_RULES,
  type WsiAction,
  type WsiState,
} from "./whoSaidIt.js";

const T0 = 1_000_000;

function apply(s: WsiState, actions: WsiAction[], now = T0): WsiState {
  for (const a of actions) {
    const out = reduceWhoSaidIt(s, a, now);
    if (out.error) throw new Error(`${a.type}: ${out.error}`);
    s = out.state;
  }
  return s;
}

/** Lobby with alice (host), bob, cara, each with 2 lines. */
function lobby(): WsiState {
  let s = createWhoSaidIt({ seed: 42, now: T0, theme: "Holiday hot take" });
  s = apply(s, [
    { type: "join", playerId: "a", name: "Alice" },
    { type: "join", playerId: "b", name: "Bob" },
    { type: "join", playerId: "c", name: "Cara" },
    { type: "submitLine", playerId: "a", text: "Fruitcake is good actually" },
    { type: "submitLine", playerId: "a", text: "Mariah Carey is a weather event" },
    { type: "submitLine", playerId: "b", text: "Elf on the shelf is surveillance" },
    { type: "submitLine", playerId: "b", text: "Eggnog is a crime" },
    { type: "submitLine", playerId: "c", text: "Die Hard is not a Christmas movie" },
    { type: "submitLine", playerId: "c", text: "Gift cards are the best gift" },
  ]);
  return s;
}

function authorOfCurrent(s: WsiState): string {
  const lineId = s.rounds[s.roundIndex]!.lineId;
  return s.lines.find((l) => l.id === lineId)!.authorId;
}

describe("Who Said It? lobby", () => {
  it("first joiner is host and names are de-duplicated", () => {
    let s = createWhoSaidIt({ seed: 1, now: T0 });
    s = apply(s, [
      { type: "join", playerId: "x", name: "  Sam  " },
      { type: "join", playerId: "y", name: "sam" },
    ]);
    expect(s.hostId).toBe("x");
    expect(s.players.map((p) => p.name)).toEqual(["Sam", "sam 2"]);
  });

  it("rejects empty names, too many lines and duplicate lines", () => {
    let s = createWhoSaidIt({ seed: 1, now: T0 });
    expect(reduceWhoSaidIt(s, { type: "join", playerId: "x", name: "   " }, T0).error).toBeTruthy();
    s = apply(s, [{ type: "join", playerId: "x", name: "X" }]);
    for (let i = 0; i < WSI_RULES.linesMax; i++) {
      s = apply(s, [{ type: "submitLine", playerId: "x", text: `line ${i}` }]);
    }
    expect(reduceWhoSaidIt(s, { type: "submitLine", playerId: "x", text: "one more" }, T0).error).toMatch(/Max/);
    s = apply(s, [{ type: "join", playerId: "y", name: "Y" }]);
    expect(reduceWhoSaidIt(s, { type: "submitLine", playerId: "y", text: "LINE 0" }, T0).error).toMatch(/already/);
  });

  it("needs 3 ready players and only the host can start", () => {
    let s = createWhoSaidIt({ seed: 1, now: T0 });
    s = apply(s, [
      { type: "join", playerId: "a", name: "A" },
      { type: "join", playerId: "b", name: "B" },
      { type: "submitLine", playerId: "a", text: "one" },
      { type: "submitLine", playerId: "a", text: "two" },
    ]);
    expect(viewWhoSaidIt(s, "a").canStart).toBe(false);
    expect(reduceWhoSaidIt(s, { type: "start", playerId: "a" }, T0).error).toMatch(/Need 3/);
    const ready = lobby();
    expect(reduceWhoSaidIt(ready, { type: "start", playerId: "b" }, T0).error).toMatch(/host/);
    expect(reduceWhoSaidIt(ready, { type: "start", playerId: "a" }, T0).error).toBeUndefined();
  });

  it("hides other players' lines in the lobby", () => {
    const v = viewWhoSaidIt(lobby(), "b");
    expect(v.you?.lines.map((l) => l.text)).toEqual(["Elf on the shelf is surveillance", "Eggnog is a crime"]);
    expect(JSON.stringify(v)).not.toContain("Fruitcake");
  });

  it("host can kick in the lobby; kicked players can't rejoin and their lines are removed", () => {
    let s = apply(lobby(), [{ type: "kick", playerId: "a", targetId: "c" }]);
    expect(s.players.map((p) => p.id)).toEqual(["a", "b"]);
    expect(s.lines.some((l) => l.authorId === "c")).toBe(false);
    expect(reduceWhoSaidIt(s, { type: "join", playerId: "c", name: "Cara" }, T0).error).toMatch(/removed/);
    expect(reduceWhoSaidIt(s, { type: "kick", playerId: "b", targetId: "a" }, T0).error).toMatch(/host/);
  });
});

describe("Who Said It? rounds", () => {
  it("plays every line, balanced across authors, deterministically", () => {
    const s1 = apply(lobby(), [{ type: "start", playerId: "a" }]);
    const s2 = apply(lobby(), [{ type: "start", playerId: "a" }]);
    expect(s1.rounds).toEqual(s2.rounds);
    expect(s1.rounds).toHaveLength(6);
    expect(s1.phase).toBe("vote");
    expect(s1.deadline).toBe(T0 + s1.timing.voteMs);
    // Round-robin: the first three rounds have three different authors.
    const authors = s1.rounds.slice(0, 3).map((r) => s1.lines.find((l) => l.id === r.lineId)!.authorId);
    expect(new Set(authors).size).toBe(3);
  });

  it("never shows the author while voting, and the author can't vote", () => {
    const s = apply(lobby(), [{ type: "start", playerId: "a" }]);
    const author = authorOfCurrent(s);
    const other = ["a", "b", "c"].find((id) => id !== author)!;
    const v = viewWhoSaidIt(s, other);
    expect(v.reveal).toBeNull();
    expect(JSON.stringify(v.round)).not.toContain(`"authorId"`);
    expect(v.round?.suspects.map((x) => x.id)).not.toContain(other);
    expect(viewWhoSaidIt(s, author).round?.isYourLine).toBe(true);
    expect(reduceWhoSaidIt(s, { type: "vote", playerId: author, suspectId: other }, T0).error).toMatch(/own line/);
  });

  it("scores correct guesses for voters and fooled votes for the author", () => {
    let s = apply(lobby(), [{ type: "start", playerId: "a" }]);
    const author = authorOfCurrent(s);
    const [v1, v2] = ["a", "b", "c"].filter((id) => id !== author) as [string, string];
    // v1 guesses right, v2 guesses v1 (wrong).
    s = apply(s, [
      { type: "vote", playerId: v1, suspectId: author },
      { type: "vote", playerId: v2, suspectId: v1 },
    ]);
    expect(s.phase).toBe("reveal"); // everyone connected voted -> auto reveal
    expect(s.scores[v1]).toBe(1);
    expect(s.scores[author]).toBe(1);
    expect(s.scores[v2]).toBe(0);
    const reveal = viewWhoSaidIt(s, v2).reveal!;
    expect(reveal.authorId).toBe(author);
    expect(reveal.correct).toBe(1);
    expect(reveal.fooled).toBe(1);
  });

  it("a disconnected player doesn't block the round; the timer always does its job", () => {
    let s = apply(lobby(), [{ type: "start", playerId: "a" }]);
    const author = authorOfCurrent(s);
    const [v1, v2] = ["a", "b", "c"].filter((id) => id !== author) as [string, string];
    s = apply(s, [
      { type: "connection", playerId: v2, connected: false },
      { type: "vote", playerId: v1, suspectId: author },
    ]);
    expect(s.phase).toBe("reveal");

    let t = apply(lobby(), [{ type: "start", playerId: "a" }]);
    expect(tickWhoSaidIt(t, T0 + 1000)).toBe(t); // unchanged -> same object
    t = tickWhoSaidIt(t, T0 + t.timing.voteMs);
    expect(t.phase).toBe("reveal");
    t = tickWhoSaidIt(t, t.deadline!);
    expect(t.phase).toBe("vote");
    expect(t.roundIndex).toBe(1);
  });

  it("late joiners are turned away but reconnects keep their seat", () => {
    let s = apply(lobby(), [{ type: "start", playerId: "a" }]);
    expect(reduceWhoSaidIt(s, { type: "join", playerId: "z", name: "Zed" }, T0).error).toMatch(/already started/);
    s = apply(s, [
      { type: "connection", playerId: "b", connected: false },
      { type: "join", playerId: "b", name: "ignored" },
    ]);
    expect(s.players.find((p) => p.id === "b")).toMatchObject({ name: "Bob", connected: true });
  });

  it("hands host to the next connected player when the host disappears", () => {
    let s = apply(lobby(), [{ type: "connection", playerId: "a", connected: false }], T0);
    expect(tickWhoSaidIt(s, T0 + 1000).hostId).toBe("a");
    s = tickWhoSaidIt(s, T0 + s.timing.hostTimeoutMs);
    expect(s.hostId).toBe("b");
  });
});

describe("Who Said It? full game", () => {
  function playToEnd(): WsiState {
    let s = apply(lobby(), [{ type: "start", playerId: "a" }]);
    let now = T0;
    while (s.phase === "vote") {
      const author = authorOfCurrent(s);
      const voters = ["a", "b", "c"].filter((id) => id !== author);
      // "a" always guesses right; everyone else always guesses wrong.
      for (const v of voters) {
        const wrong = ["a", "b", "c"].find((id) => id !== v && id !== author)!;
        s = apply(s, [{ type: "vote", playerId: v, suspectId: v === "a" ? author : wrong }], now);
      }
      now += 1000;
      s = tickWhoSaidIt(s, s.deadline!); // leave reveal
      now = s.deadline ?? now;
    }
    expect(s.phase).toBe("funniest");
    const v = viewWhoSaidIt(s, "b").funniest!;
    expect(v.lines).toHaveLength(6);
    const target = s.lines.find((l) => l.authorId === "c")!.id;
    expect(reduceWhoSaidIt(s, { type: "voteFunniest", playerId: "c", lineId: target }, now).error).toMatch(/someone else/);
    const aLine = s.lines.find((l) => l.authorId === "a")!.id;
    s = apply(
      s,
      [
        { type: "voteFunniest", playerId: "a", lineId: target },
        { type: "voteFunniest", playerId: "b", lineId: target },
        { type: "voteFunniest", playerId: "c", lineId: aLine },
      ],
      now,
    );
    return s;
  }

  it("ends with standings, awards and a best line", () => {
    const s = playToEnd();
    expect(s.phase).toBe("results");
    expect(s.endedAt).not.toBeNull();
    const summary = viewWhoSaidIt(s, null).summary!;
    expect(summary.roundsPlayed).toBe(6);
    expect(summary.playerCount).toBe(3);
    expect(summary.standings[0]!.rank).toBe(1);
    const total = summary.standings.reduce((n, r) => n + r.score, 0);
    expect(total).toBe(6 * 2); // every vote gives exactly one point to someone
    expect(summary.bestLine?.author).toBe("Cara");
    expect(summary.bestLine?.votes).toBe(2);
    expect(summary.awards.map((a) => a.key)).toContain("winner");

    const text = formatResults(summary);
    expect(text.split("\n").length).toBeGreaterThanOrEqual(2);
    expect(text.split("\n").length).toBeLessThanOrEqual(5);
    expect(text).toContain("Best line");
  });

  it("host can skip a stalled phase", () => {
    const s = apply(lobby(), [{ type: "start", playerId: "a" }, { type: "skip", playerId: "a" }]);
    expect(s.phase).toBe("reveal");
    expect(reduceWhoSaidIt(s, { type: "skip", playerId: "b" }, T0).error).toMatch(/host/);
  });
});
