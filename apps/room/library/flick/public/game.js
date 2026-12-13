// Flick: swipe up to throw into a moving goal. Streaks score extra and speed the goal up.
import { fx, clamp } from "./fx.js";

export default {
  create(api, g) {
    const T = api.tuning;
    const gravity = clamp(T.gravity, 300, 2000, 900);
    const power = clamp(T.throwPower, 0.5, 2, 1);
    const goalW = clamp(T.goalWidth, 60, 220, 110);
    const pts = clamp(T.points, 1, 100, 10);
    const streakBonus = clamp(T.streakBonus, 0, 50, 5);
    const f = fx(api, g);
    const goal = { x: api.w / 2, y: api.top + 90, dir: api.rng() < 0.5 ? -1 : 1, speed: clamp(T.goalSpeed, 0, 400, 120) * (1 + (api.round - 1) * 0.25) };
    let ball = null; // { x, y, vx, vy, scored, wasAbove }
    let swipe = null;
    let streak = 0;
    const restX = () => api.w / 2;
    const restY = () => api.h - 90;

    function reset() { ball = null; }

    return {
      /** My ball while it's in the air, for other players' ghosts. */
      ghost: () => (ball ? [ball.x, ball.y] : null),
      ghostGlyph: api.cast.ball ?? "🏀",
      down(px, py, id) { if (!ball) swipe = { x: px, y: py, t: performance.now(), id }; },
      up(px, py, id) {
        if (!swipe || swipe.id !== id || ball) return;
        const dt = Math.max(30, performance.now() - swipe.t) / 1000;
        const dx = px - swipe.x;
        const dy = py - swipe.y;
        swipe = null;
        if (dy > -30) return; // not an upward flick
        // Never higher than the top of the play area, so the ball never leaves the screen.
        const maxVy = Math.sqrt(2 * gravity * (restY() - api.top));
        const vy = Math.max(-maxVy, (dy / dt) * 0.55 * power);
        const vx = Math.max(-700, Math.min(700, (dx / dt) * 0.55 * power));
        ball = { x: restX(), y: restY(), vx, vy, scored: false, rot: 0 };
      },
      update(dt) {
        goal.x += goal.dir * goal.speed * (1 + streak * 0.08) * dt;
        if (goal.x < goalW / 2 + 10) { goal.x = goalW / 2 + 10; goal.dir = 1; }
        if (goal.x > api.w - goalW / 2 - 10) { goal.x = api.w - goalW / 2 - 10; goal.dir = -1; }
        if (ball) {
          const prevY = ball.y;
          ball.vy += gravity * dt;
          ball.x += ball.vx * dt;
          ball.y += ball.vy * dt;
          ball.rot += ball.vx * dt * 0.02;
          // Scores when it comes DOWN through the goal's mouth.
          if (!ball.scored && ball.vy > 0 && prevY < goal.y && ball.y >= goal.y && Math.abs(ball.x - goal.x) < goalW / 2) {
            ball.scored = true;
            streak += 1;
            const n = pts + streakBonus * (streak - 1);
            api.add(n);
            f.pop((api.copy.score ?? "+{n}").replace("{n}", n), goal.x, goal.y - 30);
            if (streak > 1) f.pop((api.copy.streak ?? "Streak x{n}!").replace("{n}", streak), goal.x, goal.y + 30, api.color("accent", "#f2a541"));
            f.burst(goal.x, goal.y, api.color("highlight", "#ffc145"), 14);
            api.buzz(15);
            setTimeout(reset, 250);
          }
          if (ball && (ball.y > api.h + 60 || ball.x < -60 || ball.x > api.w + 60)) {
            if (!ball.scored) {
              streak = 0;
              f.pop(api.copy.miss ?? "Miss", Math.max(40, Math.min(api.w - 40, ball.x)), api.h - 140, api.color("muted", "#9aa8b5"));
            }
            reset();
          }
        }
        f.update(dt);
      },
      draw() {
        f.begin();
        // Goal: a rim line with the goal emoji behind it.
        api.emoji(api.cast.goal ?? "🗑️", goal.x, goal.y + 34, 64);
        g.strokeStyle = api.color("goal", "#f4f6f8");
        g.lineWidth = 5;
        g.lineCap = "round";
        g.beginPath();
        g.moveTo(goal.x - goalW / 2, goal.y);
        g.lineTo(goal.x + goalW / 2, goal.y);
        g.stroke();
        if (streak > 2) api.emoji(api.cast.swish ?? "🔥", goal.x + goalW / 2 + 18, goal.y - 4, 26);
        // The ball: in flight, or waiting at the bottom with a hint arrow.
        if (ball) api.emoji(api.cast.ball ?? "🏀", ball.x, ball.y, 44 * Math.max(0.6, 1 - (restY() - ball.y) / api.h / 2), ball.rot);
        else {
          api.emoji(api.cast.ball ?? "🏀", restX(), restY(), 48);
          g.globalAlpha = 0.35 + 0.25 * Math.sin(performance.now() / 200);
          api.text("↑", restX(), restY() - 60, 34, api.color("text", "#fff"));
          g.globalAlpha = 1;
        }
        f.end();
      },
    };
  },
};
