// Reaction: wait for the signal, then tap. Everyone gets the signal at the same moments
// (same seed, same round clock). Faster = more points; tapping early costs points.
import { fx, clamp } from "./fx.js";

export default {
  create(api, g) {
    const T = api.tuning;
    const signals = clamp(T.signals, 1, 12, 5);
    const maxPts = clamp(T.maxPoints, 10, 500, 100);
    const earlyPenalty = clamp(T.earlyPenalty, 0, 200, 30);
    const minWait = clamp(T.minWaitSeconds, 0.5, 5, 1.5);
    const maxWait = Math.max(minWait + 0.2, clamp(T.maxWaitSeconds, 1, 8, 4));
    const f = fx(api, g);
    // Signal times relative to the round start, fitted inside the round.
    const roundLen = api.timeLeft();
    const times = [];
    let t0 = 0.8;
    for (let i = 0; i < signals; i++) {
      t0 += minWait + api.rng() * (maxWait - minWait);
      if (t0 > roundLen - 1.2) break;
      times.push(t0);
      t0 += 1.2; // time to react and reset
    }
    let clock = 0;
    let idx = 0; // next signal
    let lit = false; // signal showing and not yet tapped
    let litAt = 0;
    let flash = 0;
    let lastMs = null;

    return {
      down() {
        if (lit) {
          const ms = Math.round((clock - litAt) * 1000);
          const n = Math.max(5, Math.round(maxPts * Math.max(0, 1 - ms / 1000)));
          api.add(n);
          lit = false;
          lastMs = ms;
          flash = 1;
          f.pop((api.copy.fast ?? "{ms} ms!").replace("{ms}", ms), api.w / 2, api.h * 0.32);
          f.pop(`+${n}`, api.w / 2, api.h * 0.4, api.color("highlight", "#ffc145"));
          f.burst(api.w / 2, api.h * 0.55, api.color("goColor", "#2e933c"), 18);
          api.buzz(20);
        } else if (idx < times.length) {
          api.add(-earlyPenalty);
          f.pop((api.copy.early ?? "Too early! -{n}").replace("{n}", earlyPenalty), api.w / 2, api.h * 0.32, api.color("danger", "#ff3b30"));
          f.shake(12);
        }
      },
      update(dt) {
        clock += dt;
        if (!lit && idx < times.length && clock >= times[idx]) {
          lit = true;
          litAt = times[idx];
          idx += 1;
          api.buzz(40);
        }
        // Missed it: the signal goes away after a second.
        if (lit && clock - litAt > 1) lit = false;
        flash = Math.max(0, flash - dt * 2);
        if (!lit && idx >= times.length && clock > (times.at(-1) ?? 0) + 1.2) api.done();
        f.update(dt);
      },
      draw(t) {
        g.fillStyle = lit ? api.color("goColor", "#2e933c") : api.color("ready", "#3d2b1f");
        g.fillRect(0, 0, api.w, api.h);
        f.begin();
        const cx = api.w / 2;
        const cy = api.h * 0.55;
        if (lit) {
          api.emoji(api.cast.signal ?? "🔔", cx, cy, 140 + Math.sin(t * 30) * 6);
          api.text(api.copy.tapNow ?? "TAP!", cx, cy + 120, 44);
        } else {
          api.emoji(api.cast.wait ?? "🌵", cx, cy, 110);
          api.text(api.copy.waitText ?? "Wait for it…", cx, cy + 110, 24, api.color("muted", "#c9b8a8"));
        }
        if (lastMs !== null) api.text(`${lastMs} ms`, cx, api.top + 30, 18, api.color("muted", "#c9b8a8"));
        for (let i = 0; i < times.length; i++) {
          g.fillStyle = i < idx ? api.color("highlight", "#ffc145") : api.color("surface", "#3d2b1f");
          g.beginPath();
          g.arc(cx + (i - (times.length - 1) / 2) * 22, api.h - 40, 7, 0, Math.PI * 2);
          g.fill();
        }
        f.end();
      },
    };
  },
};
