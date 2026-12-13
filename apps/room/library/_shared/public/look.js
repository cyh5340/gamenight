// The game's look, from game.config.json: font, shapes, background, particles, score bar and
// art. "look" is chosen per re-theme; "art" (images and font fetched for this game, plus their
// credits) is filled in by the platform. Anything missing or unknown falls back to the defaults.

const pickOne = (v, allowed, dflt) => (allowed.includes(v) ? v : dflt);

export function createLook(config) {
  const look = config.look ?? {};
  const art = config.art ?? {};
  const palette = config.palette ?? {};
  const color = (name, dflt) => palette[name] ?? dflt;
  // Drifting scenery must never look like something you can catch/tap: not a cast member.
  const castEmoji = new Set(Object.values(config.cast ?? {}).flat().filter((v) => typeof v === "string"));
  const driftOk = typeof look.drift === "string" && look.drift && !castEmoji.has(look.drift);
  const L = {
    shape: pickOne(look.shape, ["rounded", "pill", "square", "sticker"], "rounded"),
    // "drift" needs its own scenery emoji; without one it falls back to dots.
    background: pickOne(look.background === "drift" && !driftOk ? "dots" : look.background, ["solid", "gradient", "dots", "stripes", "stars", "drift"], "solid"),
    particles: pickOne(look.particles, ["burst", "confetti", "sparkle", "hearts", "smoke"], "burst"),
    hud: pickOne(look.hud, ["bar", "bubble", "ribbon"], "bar"),
    drift: driftOk ? look.drift : null,
    font: "-apple-system, system-ui, sans-serif",
  };

  // ---- CSS: font, shapes, background for the HTML screens ----
  const root = document.documentElement;
  document.body.classList.add(`shape-${L.shape}`);
  if (art.fontCss && art.fontFamily) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = art.fontCss;
    document.head.appendChild(link);
    L.font = `"${art.fontFamily}", -apple-system, system-ui, sans-serif`;
    root.style.setProperty("--display", L.font);
    // Canvas text needs the font loaded before it's used.
    document.fonts?.load(`700 20px "${art.fontFamily}"`).catch(() => {});
  }

  // ---- images (fetched for this game) drawn instead of the matching emoji ----
  const images = new Map();
  for (const [emoji, src] of Object.entries(art.images ?? {})) {
    const img = new Image();
    img.decoding = "async";
    img.src = src;
    images.set(emoji, img);
  }
  L.image = (ch) => {
    const img = images.get(ch);
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  };
  /** HTML for a cast member: its image if we have one, else the emoji. */
  L.html = (ch, esc) => (images.has(ch) ? `<img class="art" src="${esc(art.images[ch])}" alt="">` : esc(ch));

  // ---- animated background, drawn on the canvas behind everything ----
  let seeds = null;
  const seeded = (n, w, h) => {
    if (!seeds || seeds.w !== w || seeds.h !== h) {
      let a = 1234567;
      const r = () => ((a = (a * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      seeds = { w, h, list: Array.from({ length: n }, () => ({ x: r() * w, y: r() * h, s: 0.4 + r(), p: r() * 6.28 })) };
    }
    return seeds.list;
  };
  L.drawBackground = (g, t, w, h) => {
    const bg = color("background", "#101820");
    const surface = color("surface", "#1b2733");
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    if (L.background === "gradient") {
      const grd = g.createLinearGradient(0, 0, 0, h);
      grd.addColorStop(0, bg);
      grd.addColorStop(1, surface);
      g.fillStyle = grd;
      g.fillRect(0, 0, w, h);
    } else if (L.background === "dots") {
      g.fillStyle = surface;
      for (let y = 12; y < h; y += 28) for (let x = (y / 28) % 2 ? 26 : 12; x < w; x += 28) g.fillRect(x, y, 4, 4);
    } else if (L.background === "stripes") {
      g.save();
      g.globalAlpha = 0.35;
      g.fillStyle = surface;
      const off = (t * 12) % 56;
      g.translate(-off, 0);
      for (let x = -h; x < w + 56; x += 56) {
        g.beginPath();
        g.moveTo(x, 0);
        g.lineTo(x + 28, 0);
        g.lineTo(x + 28 + h, h);
        g.lineTo(x + h, h);
        g.fill();
      }
      g.restore();
    } else if (L.background === "stars") {
      g.fillStyle = color("text", "#ffffff");
      for (const s of seeded(70, w, h)) {
        g.globalAlpha = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t * 2 * s.s + s.p));
        g.fillRect(s.x, s.y, 1.5 * s.s + 0.5, 1.5 * s.s + 0.5);
      }
      g.globalAlpha = 1;
    } else if (L.background === "drift" && L.drift) {
      // Faint, small, slow, and always the plain glyph (never a fetched game image).
      g.globalAlpha = 0.1;
      g.font = `28px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      for (const s of seeded(10, w, h)) {
        const y = (s.y + t * 12 * s.s) % (h + 60) - 30;
        g.fillText(L.drift, s.x + Math.sin(t * s.s + s.p) * 14, y);
      }
      g.globalAlpha = 1;
    }
  };

  /** Draw a cast member: its fetched image if loaded, else the emoji glyph. */
  L.drawEmoji = (g, ch, x, y, size, rot = 0) => {
    g.save();
    g.translate(x, y);
    if (rot) g.rotate(rot);
    const img = L.image(ch);
    if (img) g.drawImage(img, -size / 2, -size / 2, size, size);
    else {
      g.font = `${size}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(ch, 0, size * 0.06);
    }
    g.restore();
  };

  /** Credits for fetched art and fonts (some licenses require them). */
  L.credits = Array.isArray(art.credits) ? art.credits.filter((c) => typeof c === "string").slice(0, 6) : [];
  L.creditsHtml = (esc) => (L.credits.length ? `<p class="credits">${L.credits.map(esc).join(" · ")}</p>` : "");

  return L;
}
