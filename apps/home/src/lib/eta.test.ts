import { describe, expect, it } from "vitest";
import { DEFAULT_BUILD_MS, estimateBuildMs, formatEta } from "./eta";

describe("build ETA", () => {
  it("defaults with no history", () => expect(estimateBuildMs([])).toBe(DEFAULT_BUILD_MS));
  it("uses the median and ignores junk", () => {
    expect(estimateBuildMs([200_000, 180_000, 600_000, Number.NaN, -5])).toBe(200_000);
    expect(estimateBuildMs([180_000, 240_000])).toBe(210_000);
  });
  it("clamps outliers", () => {
    expect(estimateBuildMs([10_000])).toBe(120_000);
    expect(estimateBuildMs([3_600_000])).toBe(720_000);
  });
  it("rounds up to whole minutes", () => {
    expect(formatEta(190_000)).toBe("about 4 min");
    expect(formatEta(240_000)).toBe("about 4 min");
    expect(formatEta(5_000)).toBe("about 1 min");
  });
});
