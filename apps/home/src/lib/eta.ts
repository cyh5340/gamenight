// Build-time estimate for "ready in about N min" messages, from recent real builds.

/** Before there's any history: measured live builds on 2026-12-12 took 3.2–4.4 min. */
export const DEFAULT_BUILD_MS = 4 * 60_000;
const MIN_MS = 2 * 60_000;
const MAX_MS = 12 * 60_000;

/** Median of recent build durations (ms), clamped to a sane range. */
export function estimateBuildMs(recentDurations: number[]): number {
  const xs = recentDurations.filter((d) => Number.isFinite(d) && d > 0).sort((a, b) => a - b);
  if (xs.length === 0) return DEFAULT_BUILD_MS;
  const mid = Math.floor(xs.length / 2);
  const median = xs.length % 2 ? xs[mid]! : (xs[mid - 1]! + xs[mid]!) / 2;
  return Math.min(MAX_MS, Math.max(MIN_MS, median));
}

/** "about 4 min"; rounds up so we under-promise. */
export function formatEta(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  return `about ${min} min`;
}
