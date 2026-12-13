// Memory: flip two cards, find pairs. Clear the board for a bonus and a bigger board.
// Same seed for everyone in the round, so everyone races on the same layout.
import { fx, clamp } from "./fx.js";

export default {
  create(api, g) {
    const T = api.tuning;
    const matchPts = clamp(T.matchPoints, 1, 200, 20);
    const clearBonus = clamp(T.clearBonus, 0, 500, 50);
    const penalty = clamp(T.mistakePenalty, 0, 50, 0);
    const faces = (Array.isArray(api.cast.faces) && api.cast.faces.length >= 4 ? api.cast.faces : ["🐶", "🐱", "🦊", "🐼", "🐸", "🐵", "🦄", "🐙"]).slice(0, 12);
    let pairs = Math.min(faces.length, clamp(T.startPairs, 3, 10, 6));
    const f = fx(api, g);
    let cards = [];
    let open = []; // indexes of face-up unmatched cards
    let lock = 0; // seconds until mismatched cards flip back
    let layout = null;

    function deal() {
      const pick = [...faces].sort(() => api.rng() - 0.5).slice(0, pairs);
      const deck = [...pick, ...pick].map((face) => ({ face, up: false, done: false, flip: 0 }));
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(api.rng() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      cards = deck;
      open = [];
      layout = null;
    }

    function grid() {
      if (layout && layout.w === api.w && layout.h === api.h) return layout;
      const n = cards.length;
      const areaTop = api.top + 10;
      const areaH = api.h - areaTop - 20;
      let best = null;
      // At least 3 columns once there are more than 6 cards: a 2-wide wall of cards reads badly.
      for (let cols = n > 6 ? 3 : 2; cols <= 6; cols++) {
        const rows = Math.ceil(n / cols);
        const s = Math.min((api.w - 24) / cols, areaH / rows) - 8;
        if (!best || s > best.s) best = { cols, rows, s };
      }
      const { cols, rows, s } = best;
      const ox = (api.w - cols * (s + 8)) / 2 + 4;
      const oy = areaTop + (areaH - rows * (s + 8)) / 2 + 4;
      layout = { w: api.w, h: api.h, cols, s, ox, oy };
      return layout;
    }

    const pos = (i) => {
      const L = grid();
      return { x: L.ox + (i % L.cols) * (L.s + 8), y: L.oy + Math.floor(i / L.cols) * (L.s + 8), s: L.s };
    };

    deal();

    return {
      down(px, py) {
        if (lock > 0) return;
        for (let i = 0; i < cards.length; i++) {
          const c = cards[i];
          const p = pos(i);
          if (px < p.x || px > p.x + p.s || py < p.y || py > p.y + p.s || c.up || c.done) continue;
          c.up = true;
          open.push(i);
          api.buzz(5);
          if (open.length === 2) {
            const [a, b] = open.map((k) => cards[k]);
            if (a.face === b.face) {
              a.done = b.done = true;
              open = [];
              api.add(matchPts);
              const q = pos(i);
              f.pop((api.copy.match ?? "+{n}").replace("{n}", matchPts), q.x + q.s / 2, q.y);
              f.burst(q.x + q.s / 2, q.y + q.s / 2, api.color("highlight", "#ffc145"));
              if (cards.every((x) => x.done)) {
                api.add(clearBonus);
                f.pop((api.copy.cleared ?? "Cleared! +{n}").replace("{n}", clearBonus), api.w / 2, api.h / 2, api.color("accent", "#ff6fb5"));
                pairs = Math.min(faces.length, pairs + 2);
                setTimeout(deal, 600);
              }
            } else {
              lock = 0.7;
              if (penalty) api.add(-penalty);
            }
          }
          return;
        }
      },
      update(dt) {
        if (lock > 0) {
          lock -= dt;
          if (lock <= 0) {
            for (const k of open) cards[k].up = false;
            open = [];
          }
        }
        for (const c of cards) c.flip += ((c.up || c.done ? 1 : 0) - c.flip) * Math.min(1, dt * 14);
        f.update(dt);
      },
      draw() {
        f.begin();
        cards.forEach((c, i) => {
          const p = pos(i);
          const sx = Math.abs(Math.cos(c.flip * Math.PI)); // card turns over
          const faceUp = c.flip > 0.5;
          g.save();
          g.translate(p.x + p.s / 2, p.y + p.s / 2);
          g.scale(Math.max(0.05, sx), 1);
          g.globalAlpha = c.done ? 0.45 : 1;
          g.fillStyle = faceUp ? api.color("cardFace", "#fff4fb") : api.color("card", "#ff6fb5");
          roundRect(g, -p.s / 2, -p.s / 2, p.s, p.s, 12);
          g.fill();
          if (faceUp) api.emoji(c.face, 0, 0, p.s * 0.62);
          else api.emoji(api.cast.player ?? "🃏", 0, 0, p.s * 0.35);
          g.restore();
        });
        f.end();
      },
    };
  },
};

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
