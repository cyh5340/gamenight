// Dodge: steer by dragging; avoid falling hazards, grab pickups, survive to score.
import { fx, pick, clamp } from "./fx.js";

export default {
  create(api, g) {
    const T = api.tuning;
    const speedUp = clamp(T.speedUpPerRound, 1, 2, 1.25) ** (api.round - 1);
    const hazardSpeed = clamp(T.hazardSpeed, 80, 700, 260) * speedUp;
    const hazardEvery = 1 / (clamp(T.hazardsPerSecond, 0.5, 8, 2.4) * speedUp);
    const perSec = clamp(T.pointsPerSecond, 1, 50, 10);
    const pickupPts = clamp(T.pickupPoints, 0, 200, 25);
    const size = clamp(T.playerSize, 30, 90, 54);
    let lives = clamp(T.lives, 1, 9, 3);
    const f = fx(api, g);
    const things = [];
    let x = api.w / 2;
    let y = api.h * 0.75;
    let tx = x;
    let ty = y;
    let grab = null; // finger offset, so the ship doesn't hide under the thumb
    let spawnIn = 0.6;
    let pickupIn = 2;
    let invuln = 0;
    let carry = 0;
    let out = false;

    return {
      /** Where my ship is, for other players' ghosts. */
      ghost: () => (out ? null : [x, y]),
      down(px, py) { grab = [x - px, y - py]; },
      move(px, py) { if (grab) { tx = px + grab[0]; ty = py + grab[1]; } },
      up() { grab = null; },
      update(dt, t) {
        if (out) return f.update(dt);
        x += (tx - x) * Math.min(1, dt * 16);
        y += (ty - y) * Math.min(1, dt * 16);
        x = Math.max(size / 2, Math.min(api.w - size / 2, x));
        y = Math.max(api.top + size, Math.min(api.h - size / 2, y));
        carry += perSec * dt;
        if (carry >= 1) { api.add(Math.floor(carry)); carry -= Math.floor(carry); }
        invuln = Math.max(0, invuln - dt);

        spawnIn -= dt;
        if (spawnIn <= 0) {
          spawnIn += hazardEvery * (0.5 + api.rng());
          const s = 34 + api.rng() * 30;
          things.push({ kind: "hazard", ch: pick(api.rng, api.cast.hazard, "☄️"), x: api.rng() * api.w, y: api.top - s, s, v: hazardSpeed * (0.7 + api.rng() * 0.6), drift: (api.rng() - 0.5) * 60, rot: 0, spin: (api.rng() - 0.5) * 4 });
        }
        pickupIn -= dt;
        if (pickupIn <= 0) {
          pickupIn = 1.5 + api.rng() * 2;
          things.push({ kind: "pickup", ch: api.cast.pickup ?? "⭐", x: 30 + api.rng() * (api.w - 60), y: api.top - 30, s: 36, v: hazardSpeed * 0.6, drift: 0, rot: 0, spin: 1 });
        }
        for (let i = things.length - 1; i >= 0; i--) {
          const o = things[i];
          o.y += o.v * dt;
          o.x += o.drift * dt;
          o.rot += o.spin * dt;
          if (o.y > api.h + 60) { things.splice(i, 1); continue; }
          if (Math.hypot(o.x - x, o.y - y) > (o.s + size) * 0.38) continue;
          if (o.kind === "pickup") {
            things.splice(i, 1);
            api.add(pickupPts);
            f.pop(`+${pickupPts}`, o.x, o.y);
            f.burst(o.x, o.y, api.color("highlight", "#ffc145"));
          } else if (invuln <= 0) {
            things.splice(i, 1);
            lives -= 1;
            invuln = 1.2;
            f.burst(x, y, api.color("danger", "#ff3b30"), 18);
            f.shake(14);
            f.pop(lives > 0 ? api.copy.hit ?? "Ouch!" : api.copy.out ?? "Out!", x, y - 40, api.color("danger", "#ff3b30"));
            if (lives <= 0) { out = true; api.done(); }
          }
        }
        f.update(dt);
      },
      draw(t) {
        f.begin();
        for (const o of things) api.emoji(o.ch, o.x, o.y, o.s, o.rot);
        if (!out && (invuln <= 0 || Math.floor(t * 12) % 2 === 0)) api.emoji(api.cast.player ?? "🚀", x, y, size);
        f.end();
        for (let i = 0; i < lives; i++) api.emoji(api.cast.life ?? "❤️", 22 + i * 26, api.top + 14, 20);
      },
    };
  },
};
