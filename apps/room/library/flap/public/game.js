// Flap: tap to flap through the gaps. Hit a wall and you're done for the round.
import { fx, clamp } from "./fx.js";

export default {
  create(api, g) {
    const T = api.tuning;
    const gravity = clamp(T.gravity, 600, 3000, 1400);
    const flap = clamp(T.flapPower, 200, 800, 430);
    const scroll = clamp(T.scrollSpeed, 80, 400, 170) * (1 + (api.round - 1) * 0.12);
    const gap = clamp(T.gapSize, 130, 320, 190) * (1 - (api.round - 1) * 0.06);
    const every = clamp(T.wallEvery, 0.9, 3, 1.6);
    const passPts = clamp(T.passPoints, 1, 100, 10);
    const coinPts = clamp(T.coinPoints, 0, 100, 15);
    const f = fx(api, g);
    const wallW = 64;
    const walls = []; // { x, gapY, passed, coin }
    let y = api.h * 0.45;
    let vy = 0;
    let wallIn = 1.2;
    let started = false;
    let out = false;
    const bx = () => api.w * 0.3;

    return {
      /** Where my bird is, for other players' ghosts. */
      ghost: () => (out ? null : [bx(), y]),
      down() {
        if (out) return;
        started = true;
        vy = -flap;
        api.buzz(5);
      },
      update(dt) {
        if (!out && started) {
          vy += gravity * dt;
          y += vy * dt;
        }
        if (!out && started) {
          wallIn -= dt;
          if (wallIn <= 0) {
            wallIn += every;
            const lo = api.top + 40 + gap / 2;
            const hi = api.h - 60 - gap / 2;
            walls.push({ x: api.w + wallW, gapY: lo + api.rng() * Math.max(0, hi - lo), passed: false, coin: api.rng() < 0.45 });
          }
          for (const w of walls) w.x -= scroll * dt;
          while (walls.length && walls[0].x < -wallW) walls.shift();
        }
        const r = 18;
        for (const w of walls) {
          if (out) break;
          if (!w.passed && w.x + wallW / 2 < bx()) {
            w.passed = true;
            api.add(passPts);
            f.pop((api.copy.pass ?? "+{n}").replace("{n}", passPts), bx(), y - 40);
          }
          if (w.coin && Math.hypot(w.x - bx(), w.gapY - y) < 30) {
            w.coin = false;
            api.add(coinPts);
            f.pop(`+${coinPts}`, w.x, w.gapY - 30, api.color("highlight", "#ffc145"));
            f.burst(w.x, w.gapY, api.color("highlight", "#ffc145"));
          }
          const inX = Math.abs(w.x - bx()) < wallW / 2 + r * 0.8;
          const inGap = Math.abs(y - w.gapY) < gap / 2 - r * 0.8;
          if (inX && !inGap) crash();
        }
        if (!out && (y > api.h - 40 || y < api.top)) crash();
        if (out) { vy += gravity * dt; y = Math.min(api.h - 30, y + vy * dt); }
        f.update(dt);
      },
      draw(t) {
        f.begin();
        g.fillStyle = api.color("wall", "#3a7d44");
        for (const w of walls) {
          g.fillRect(w.x - wallW / 2, 0, wallW, w.gapY - gap / 2);
          g.fillRect(w.x - wallW / 2, w.gapY + gap / 2, wallW, api.h);
          if (w.coin) api.emoji(api.cast.coin ?? "🪙", w.x, w.gapY, 30);
        }
        for (let x = ((-t * scroll) % 60) - 0; x < api.w + 60; x += 60) api.emoji(api.cast.ground ?? "🌳", x, api.h - 18, 30);
        // Faces right; tilts with speed.
        g.save();
        g.translate(bx(), y);
        g.scale(-1, 1);
        api.emoji(api.cast.player ?? "🐦", 0, 0, 44, -Math.max(-0.5, Math.min(1.2, vy / 600)));
        g.restore();
        if (!started && !out) api.text(api.copy.howTo ?? "Tap to flap!", api.w / 2, api.h * 0.62, 20);
        f.end();
      },
    };

    function crash() {
      if (out) return;
      out = true;
      vy = -200;
      f.shake(14);
      f.burst(bx(), y, api.color("danger", "#ff3b30"), 16);
      f.pop(api.copy.crashed ?? "Splat!", bx(), y - 40, api.color("danger", "#ff3b30"));
      api.done();
    }
  },
};
