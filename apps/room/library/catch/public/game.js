// Catch: drag the catcher along the bottom; catch good things, avoid bad ones.
import { fx, pick, clamp } from "./fx.js";

export default {
  create(api, g) {
    const T = api.tuning;
    const speedUp = clamp(T.speedUpPerRound, 1, 2, 1.25) ** (api.round - 1);
    const fall = clamp(T.fallSpeed, 80, 600, 220) * speedUp;
    const spawnEvery = 1 / (clamp(T.spawnPerSecond, 0.5, 6, 2.2) * Math.sqrt(speedUp));
    const size = clamp(T.catcherSize, 40, 120, 70);
    const pts = { good: clamp(T.goodPoints, 1, 100, 10), golden: clamp(T.goldenPoints, 1, 300, 30), bad: clamp(T.badPenalty, 0, 200, 20) };
    const badChance = clamp(T.badChance, 0, 0.8, 0.28);
    const goldenChance = clamp(T.goldenChance, 0, 0.5, 0.07);
    const f = fx(api, g);
    const items = [];
    let x = api.w / 2;
    let target = x;
    let spawnIn = 0.4;

    const fillN = (s, n) => String(s ?? "").replace("{n}", n);

    return {
      /** Where my catcher is, for other players' ghosts. */
      ghost: () => [x, api.h - size * 0.9],
      down(px) { target = px; },
      move(px) { target = px; },
      update(dt) {
        x += (target - x) * Math.min(1, dt * 18);
        x = Math.max(size / 2, Math.min(api.w - size / 2, x));
        spawnIn -= dt;
        if (spawnIn <= 0) {
          spawnIn += spawnEvery * (0.6 + api.rng() * 0.8);
          const r = api.rng();
          const kind = r < goldenChance ? "golden" : r < goldenChance + badChance ? "bad" : "good";
          const ch = kind === "golden" ? api.cast.golden ?? "🌟" : kind === "bad" ? pick(api.rng, api.cast.bad, "💩") : pick(api.rng, api.cast.good, "🍪");
          items.push({ kind, ch, x: 30 + api.rng() * (api.w - 60), y: api.top, v: fall * (0.8 + api.rng() * 0.5), spin: (api.rng() - 0.5) * 3, rot: 0 });
        }
        const cy = api.h - size * 0.9;
        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i];
          it.y += it.v * dt;
          it.rot += it.spin * dt;
          if (Math.abs(it.y - cy) < size * 0.45 && Math.abs(it.x - x) < size * 0.6) {
            items.splice(i, 1);
            if (it.kind === "bad") {
              api.add(-pts.bad);
              f.pop(fillN(api.copy.badHit ?? "-{n}", pts.bad), it.x, cy - 40, api.color("danger", "#ff3b30"));
              f.shake(10);
            } else {
              const n = pts[it.kind];
              api.add(n);
              f.pop(fillN(it.kind === "golden" ? api.copy.goldenHit ?? "+{n}!" : api.copy.goodHit ?? "+{n}", n), it.x, cy - 40);
              f.burst(it.x, cy - 10, it.kind === "golden" ? api.color("highlight", "#ffc145") : api.color("accent", "#ff5a5f"), it.kind === "golden" ? 18 : 8);
              api.buzz(8);
            }
          } else if (it.y > api.h + 40) items.splice(i, 1);
        }
        f.update(dt);
      },
      draw() {
        f.begin();
        for (const it of items) api.emoji(it.ch, it.x, it.y, it.kind === "golden" ? 48 : 42, it.rot);
        const cy = api.h - size * 0.9;
        g.fillStyle = api.color("surface", "#1b2733");
        g.globalAlpha = 0.5;
        g.beginPath();
        g.ellipse(x, cy + size * 0.45, size * 0.55, 8, 0, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = 1;
        api.emoji(api.cast.player ?? "🧺", x, cy, size);
        f.end();
      },
    };
  },
};
