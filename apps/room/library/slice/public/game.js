// Slice: things get tossed up; swipe through them. Several in one swipe = combo. Not the bombs.
import { fx, pick, clamp } from "./fx.js";

export default {
  create(api, g) {
    const T = api.tuning;
    const tossEvery = 1 / (clamp(T.tossPerSecond, 0.4, 5, 1.6) * (1 + (api.round - 1) * 0.2));
    const gravity = clamp(T.gravity, 300, 1500, 700);
    const pts = clamp(T.points, 1, 100, 10);
    const comboBonus = clamp(T.comboBonus, 0, 50, 5);
    const bombChance = clamp(T.bombChance, 0, 0.5, 0.18);
    const bombPenalty = clamp(T.bombPenalty, 0, 200, 30);
    const size = clamp(T.itemSize, 36, 100, 62);
    const f = fx(api, g);
    const items = [];
    const halves = [];
    let trail = []; // recent finger points {x,y,t}
    let swiping = false;
    let combo = 0;
    let tossIn = 0.4;
    let clock = 0;

    function toss() {
      const n = 1 + (api.rng() < 0.3 ? 1 : 0) + (api.rng() < 0.1 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const bomb = api.rng() < bombChance;
        const x = api.w * (0.15 + api.rng() * 0.7);
        // Peak somewhere in the upper half of the screen.
        const peak = api.top + 40 + api.rng() * (api.h * 0.35);
        const vy = -Math.sqrt(2 * gravity * (api.h + size - peak));
        items.push({ bomb, ch: bomb ? api.cast.bomb ?? "💣" : pick(api.rng, api.cast.item, "🍉"), x, y: api.h + size, vx: (api.w / 2 - x) * (0.2 + api.rng() * 0.5), vy, rot: 0, spin: (api.rng() - 0.5) * 6 });
      }
    }

    function sliceAlong(x0, y0, x1, y1) {
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        // Distance from the item to the swipe segment.
        const dx = x1 - x0, dy = y1 - y0;
        const len2 = dx * dx + dy * dy || 1;
        const u = Math.max(0, Math.min(1, ((it.x - x0) * dx + (it.y - y0) * dy) / len2));
        if (Math.hypot(it.x - (x0 + u * dx), it.y - (y0 + u * dy)) > size * 0.5) continue;
        items.splice(i, 1);
        if (it.bomb) {
          api.add(-bombPenalty);
          f.burst(it.x, it.y, api.color("danger", "#ff3b30"), 24);
          f.shake(18);
          f.pop((api.copy.bombHit ?? "-{n}").replace("{n}", bombPenalty), it.x, it.y, api.color("danger", "#ff3b30"));
          combo = 0;
          continue;
        }
        combo += 1;
        const n = pts + (combo > 1 ? comboBonus * (combo - 1) : 0);
        api.add(n);
        f.pop(combo > 1 ? (api.copy.combo ?? "Combo x{n}!").replace("{n}", combo) : `+${n}`, it.x, it.y);
        f.burst(it.x, it.y, api.color("accent", "#ff4f79"), 10);
        for (const side of [-1, 1]) halves.push({ ch: it.ch, x: it.x, y: it.y, vx: it.vx + side * 120, vy: it.vy * 0.3, rot: it.rot, spin: side * 5, side });
        api.buzz(8);
      }
    }

    return {
      down(px, py) { swiping = true; combo = 0; trail = [{ x: px, y: py, t: clock }]; },
      move(px, py) {
        if (!swiping) return;
        const last = trail[trail.length - 1];
        trail.push({ x: px, y: py, t: clock });
        if (last) sliceAlong(last.x, last.y, px, py);
      },
      up() { swiping = false; combo = 0; },
      update(dt) {
        clock += dt;
        tossIn -= dt;
        if (tossIn <= 0) { tossIn += tossEvery * (0.6 + api.rng() * 0.8); toss(); }
        for (const list of [items, halves]) {
          for (let i = list.length - 1; i >= 0; i--) {
            const it = list[i];
            it.vy += gravity * dt;
            it.x += it.vx * dt;
            it.y += it.vy * dt;
            it.rot += it.spin * dt;
            if (it.y > api.h + size * 2 && it.vy > 0) list.splice(i, 1);
          }
        }
        trail = trail.filter((p) => clock - p.t < 0.15);
        f.update(dt);
      },
      draw() {
        f.begin();
        for (const it of items) api.emoji(it.ch, it.x, it.y, size, it.rot);
        for (const h of halves) {
          g.save();
          g.beginPath();
          g.rect(h.side < 0 ? h.x - size : h.x, h.y - size, size, size * 2);
          g.clip();
          api.emoji(h.ch, h.x, h.y, size, h.rot);
          g.restore();
        }
        if (trail.length > 1) {
          g.strokeStyle = api.color("blade", "#ffffff");
          g.lineCap = "round";
          g.lineJoin = "round";
          for (let i = 1; i < trail.length; i++) {
            g.lineWidth = 2 + 8 * (i / trail.length);
            g.globalAlpha = i / trail.length;
            g.beginPath();
            g.moveTo(trail[i - 1].x, trail[i - 1].y);
            g.lineTo(trail[i].x, trail[i].y);
            g.stroke();
          }
          g.globalAlpha = 1;
        }
        f.end();
      },
    };
  },
};
