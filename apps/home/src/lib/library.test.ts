import { describe, expect, it } from "vitest";
import { mergeConfig } from "./library";

const defaults = {
  _describe: { title: "Game name" },
  title: "Ornament Avalanche",
  palette: { background: "#000", accent: "#f00" },
  cast: { falling: "🎄", player: "🧺" },
  copy: { start: "Start", rounds: ["Easy", "Hard"] },
  tuning: { rounds: 3, fallSpeed: 1.5 },
};

describe("mergeConfig", () => {
  it("takes a proposed re-theme with the same shape", () => {
    const out = mergeConfig(defaults, {
      _describe: { title: "hacked" },
      title: "Pigeon Fry Frenzy",
      palette: { background: "#123", accent: "#abc" },
      cast: { falling: "🍟", player: "🐦" },
      copy: { start: "Flap!", rounds: ["Snack", "Rush", "Chaos"] },
      tuning: { rounds: 4, fallSpeed: 2 },
    }) as typeof defaults;
    expect(out.title).toBe("Pigeon Fry Frenzy");
    expect(out.cast).toEqual({ falling: "🍟", player: "🐦" });
    expect(out.copy.rounds).toEqual(["Snack", "Rush", "Chaos"]);
    expect(out.tuning).toEqual({ rounds: 4, fallSpeed: 2 });
    expect(out._describe).toEqual({ title: "Game name" }); // never overwritten
  });

  it("falls back to defaults for missing keys, wrong types and junk", () => {
    const out = mergeConfig(defaults, {
      title: "",
      palette: "red",
      cast: { falling: 7 },
      tuning: { rounds: "lots", fallSpeed: Number.NaN },
      evil: "<script>",
    }) as Record<string, unknown>;
    expect(out.title).toBe("Ornament Avalanche");
    expect(out.palette).toEqual(defaults.palette);
    expect(out.cast).toEqual({ falling: "🎄", player: "🧺" });
    expect(out.tuning).toEqual(defaults.tuning);
    expect(out).not.toHaveProperty("evil");
  });

  it("survives a proposal that isn't an object at all", () => {
    expect(mergeConfig(defaults, null)).toEqual(defaults);
    expect(mergeConfig(defaults, "nope")).toEqual(defaults);
  });
});
