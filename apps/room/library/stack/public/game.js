// Stack: a block slides back and forth; tap to drop it. Overhang is sliced off.
import { fx, clamp } from "./fx.js";

export default {
  create(api, g) {
    const T = api.tuning;
    const blockH = 34;
    const baseSpeed = clamp(T.slideSpeed, 60, 600, 180) * (1 + (api.round - 1) * 0.15);
    const speedUp = clamp(T.speedUpPerBlock, 1, 1.3, 1.05);
    const pts = clamp(T.blockPoints, 1, 100, 10);
    const bonus = clamp(T.perfectBonus, 0, 200, 15);
    const startW = api.w * clamp(T.startWidth, 0.25, 0.9, 0.6);
    const f = fx(api, g);
    const tower = [{ x: (api.w - startW) / 2, w: startW }];
    const falling = []; // sliced-off pieces
    let speed = baseSpeed;
    let mover = { x: api.rng() < 0.5 ? 0 : api.w - startW, w: startW, dir: 1 };
    let cam = 0; // how far the view has scrolled up, in blocks
    let out = false;
    let perfectStreak = 0;

    const groundY = () => api.h - 60;
    const yOf = (i) => groundY() - (i + 1) * blockH + cam * blockH;
    const colorOf = (i) => (i % 2 ? api.color("blockB", "#2ec4b6") : api.color("blockA", "#ff9f1c"));

    function drop() {
      if (out) return;
      const top = tower[tower.length - 1];
      const left = Math.max(top.x, mover.x);
      const right = Math.min(top.x + top.w, mover.x + mover.w);
      const overlap = right - left;
      const y = yOf(tower.length);
      if (overlap <= 2) {
        falling.push({ x: mover.x, w: mover.w, y, vy: 0, c: colorOf(tower.length) });
        out = true;
        f.shake(16);
        f.pop(api.copy.missed ?? "Timber!", api.w / 2, y - 30, api.color("danger", "#ff3b30"));
        api.done();
        return;
      }
      const perfect = Math.abs(mover.x - top.x) < 6;
      if (perfect) {
        perfectStreak += 1;
        tower.push({ x: top.x, w: top.w });
        api.add(pts + bonus);
        f.pop((api.copy.perfectHit ?? "Perfect! +{n}").replace("{n}", pts + bonus), top.x + top.w / 2, y - 20);
        f.burst(top.x + top.w / 2, y, api.color("highlight", "#ffc145"), 16);
        api.buzz(20);
      } else {
        perfectStreak = 0;
        if (mover.x < left) falling.push({ x: mover.x, w: left - mover.x, y, vy: 0, c: colorOf(tower.length) });
        if (mover.x + mover.w > right) falling.push({ x: right, w: mover.x + mover.w - right, y, vy: 0, c: colorOf(tower.length) });
        tower.push({ x: left, w: overlap });
        api.add(pts);
        f.pop(`+${pts}`, left + overlap / 2, y - 20);
        api.buzz(8);
      }
      speed *= speedUp;
      const w = tower[tower.length - 1].w;
      mover = { x: mover.dir > 0 ? api.w - w : 0, w, dir: -mover.dir };
    }

    return {
      down: drop,
      update(dt) {
        if (!out) {
          mover.x += mover.dir * speed * dt;
          if (mover.x <= 0) { mover.x = 0; mover.dir = 1; }
          if (mover.x + mover.w >= api.w) { mover.x = api.w - mover.w; mover.dir = -1; }
        }
        // Keep the top of the tower in the middle of the screen.
        const want = Math.max(0, tower.length - Math.floor((groundY() - api.h * 0.45) / blockH));
        cam += (want - cam) * Math.min(1, dt * 5);
        for (const p of falling) { p.vy += 1200 * dt; p.y += p.vy * dt; }
        f.update(dt);
      },
      draw() {
        f.begin();
        g.fillStyle = api.color("surface", "#22313f");
        g.fillRect(0, groundY() + cam * blockH, api.w, api.h);
        tower.forEach((b, i) => {
          g.fillStyle = colorOf(i);
          g.fillRect(b.x, yOf(i), b.w, blockH - 2);
        });
        for (const p of falling) { g.fillStyle = p.c; g.fillRect(p.x, p.y, p.w, blockH - 2); }
        if (!out) {
          g.fillStyle = colorOf(tower.length);
          g.fillRect(mover.x, yOf(tower.length), mover.w, blockH - 2);
        }
        const top = tower[tower.length - 1];
        api.emoji(api.cast.top ?? "🎂", top.x + top.w / 2, yOf(tower.length - 1) - 16, 30);
        if (perfectStreak > 1) api.emoji(api.cast.perfect ?? "✨", top.x + top.w + 16, yOf(tower.length - 1), 26);
        f.end();
      },
    };
  },
};
