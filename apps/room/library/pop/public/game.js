// Pop: targets appear and shrink away; tap them fast. Don't tap the decoys.
import { fx, pick, clamp } from "./fx.js";

export default {
  create(api, g) {
    const T = api.tuning;
    const speedUp = clamp(T.speedUpPerRound, 1, 2, 1.2) ** (api.round - 1);
    const life = clamp(T.targetLifeMs, 500, 4000, 1400) / 1000 / speedUp;
    const spawnEvery = 1 / (clamp(T.spawnPerSecond, 0.5, 6, 1.8) * speedUp);
    const size = clamp(T.targetSize, 36, 110, 64);
    const maxPts = clamp(T.maxPoints, 1, 200, 20);
    const decoyChance = clamp(T.decoyChance, 0, 0.6, 0.2);
    const bonusChance = clamp(T.bonusChance, 0, 0.4, 0.06);
    const penalty = clamp(T.decoyPenalty, 0, 200, 25);
    const f = fx(api, g);
    const targets = [];
    let spawnIn = 0.3;
    let clock = 0;

    function spawn() {
      const r = api.rng();
      const kind = r < bonusChance ? "bonus" : r < bonusChance + decoyChance ? "decoy" : "target";
      const ch = kind === "bonus" ? api.cast.bonus ?? "💎" : kind === "decoy" ? api.cast.decoy ?? "💣" : pick(api.rng, api.cast.target, "🎈");
      const pad = size * 0.7;
      targets.push({ kind, ch, x: pad + api.rng() * (api.w - pad * 2), y: api.top + pad + api.rng() * (api.h - api.top - pad * 2), born: clock, wob: api.rng() * 6 });
    }

    return {
      down(px, py) {
        // Topmost (newest) target under the finger.
        for (let i = targets.length - 1; i >= 0; i--) {
          const t = targets[i];
          const s = size * scale(t);
          if (Math.hypot(px - t.x, py - t.y) > s * 0.6) continue;
          targets.splice(i, 1);
          if (t.kind === "decoy") {
            api.add(-penalty);
            f.pop((api.copy.decoyHit ?? "-{n}").replace("{n}", penalty), t.x, t.y, api.color("danger", "#ff3b30"));
            f.burst(t.x, t.y, api.color("danger", "#ff3b30"), 16);
            f.shake(12);
          } else {
            const freshness = 1 - (clock - t.born) / life;
            const n = Math.max(1, Math.round(maxPts * (0.4 + 0.6 * freshness) * (t.kind === "bonus" ? 3 : 1)));
            api.add(n);
            f.pop(`+${n}`, t.x, t.y);
            f.burst(t.x, t.y, t.kind === "bonus" ? api.color("highlight", "#ffc145") : api.color("accent", "#ff5a5f"));
            api.buzz(8);
          }
          return;
        }
      },
      update(dt) {
        clock += dt;
        spawnIn -= dt;
        if (spawnIn <= 0) {
          spawnIn += spawnEvery * (0.5 + api.rng());
          spawn();
          if (api.rng() < 0.25 * speedUp) spawn();
        }
        for (let i = targets.length - 1; i >= 0; i--) if (clock - targets[i].born > life) targets.splice(i, 1);
        f.update(dt);
      },
      draw() {
        f.begin();
        for (const t of targets) {
          const s = size * scale(t);
          api.emoji(t.ch, t.x, t.y + Math.sin(clock * 3 + t.wob) * 4, s);
          // Shrinking ring shows how long is left.
          g.strokeStyle = t.kind === "decoy" ? api.color("danger", "#ff3b30") : api.color("highlight", "#ffc145");
          g.globalAlpha = 0.5;
          g.lineWidth = 3;
          g.beginPath();
          g.arc(t.x, t.y, s * 0.62, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - (clock - t.born) / life));
          g.stroke();
          g.globalAlpha = 1;
        }
        f.end();
      },
    };

    function scale(t) {
      const age = (clock - t.born) / life;
      return age < 0.15 ? age / 0.15 : 1 - Math.max(0, age - 0.6) * 1.2;
    }
  },
};
