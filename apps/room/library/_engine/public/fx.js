// Small visual helpers shared by the mini-games: floating "+10" text, particle bursts, shake.

export function fx(api, g) {
  const floaters = [];
  const parts = [];
  let shake = 0;
  return {
    /** "+10" that drifts up and fades. */
    pop(text, x, y, col) {
      floaters.push({ text, x, y, t: 0, col: col ?? api.color("highlight", "#ffc145") });
    },
    burst(x, y, col, n = 10) {
      const style = api.look?.particles ?? "burst";
      const cols = [col, api.color("accent", "#ff5a5f"), api.color("highlight", "#ffc145"), api.color("text", "#fff")].filter(Boolean);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const v = (style === "smoke" ? 30 : 80) + Math.random() * (style === "smoke" ? 60 : 220);
        parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - (style === "hearts" || style === "smoke" ? 80 : 0), t: 0, style, rot: Math.random() * 6, col: style === "confetti" ? cols[i % cols.length] : col ?? api.color("accent", "#ff5a5f") });
      }
    },
    shake(amount = 8) {
      shake = Math.max(shake, amount);
      api.buzz(30);
    },
    update(dt) {
      for (const f of floaters) f.t += dt;
      for (const p of parts) {
        p.t += dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += (p.style === "hearts" || p.style === "smoke" ? -40 : 500) * dt;
        p.rot += dt * 8;
      }
      while (floaters.length && floaters[0].t > 0.9) floaters.shift();
      while (parts.length && parts[0].t > 0.7) parts.shift();
      shake = Math.max(0, shake - dt * 40);
    },
    /** Wrap the scene draw so shake moves the world but not the HUD. */
    begin() {
      g.save();
      if (shake > 0) g.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    },
    end() {
      for (const p of parts) {
        const life = Math.max(0, 1 - p.t / 0.7);
        g.globalAlpha = life;
        g.fillStyle = p.col;
        if (p.style === "confetti") {
          g.save();
          g.translate(p.x, p.y);
          g.rotate(p.rot);
          g.fillRect(-4, -2, 8, 4);
          g.restore();
        } else if (p.style === "sparkle") {
          api.text("✦", p.x, p.y, 10 + 8 * life, p.col, "center", 400);
        } else if (p.style === "hearts") {
          api.text("♥", p.x, p.y, 12 + 6 * life, p.col, "center", 400);
        } else if (p.style === "smoke") {
          g.globalAlpha = life * 0.5;
          g.fillStyle = api.color("muted", "#9aa8b5");
          g.beginPath();
          g.arc(p.x, p.y, 4 + (1 - life) * 14, 0, Math.PI * 2);
          g.fill();
        } else {
          g.beginPath();
          g.arc(p.x, p.y, 4, 0, Math.PI * 2);
          g.fill();
        }
      }
      for (const f of floaters) {
        g.globalAlpha = Math.max(0, 1 - f.t / 0.9);
        api.text(f.text, f.x, f.y - f.t * 60, 24, f.col);
      }
      g.globalAlpha = 1;
      g.restore();
    },
  };
}

/** Pick one entry from a config list (or a single string). */
export function pick(rng, list, fallback) {
  const arr = Array.isArray(list) ? list : list ? [list] : [fallback];
  return arr[Math.floor(rng() * arr.length)] ?? fallback;
}

export const clamp = (v, lo, hi, dflt) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : dflt);
