// Draw-and-guess client: HTML for lobby/reveal/results, a canvas for drawing and guessing.
import { createLook } from "./look.js";

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};
const k = new URLSearchParams(location.search).get("k") ?? store.get("gn:k") ?? "";
if (k) store.set("gn:k", k);
let token = store.get("gn:token");
if (!token) {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b); // works on plain http, unlike crypto.randomUUID
  token = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  store.set("gn:token", token);
}

const config = await (await fetch("/config.json")).json();
const copy = config.copy ?? {};
const cast = config.cast ?? {};
document.title = `${config.title} · Game Night`;
for (const [name, value] of Object.entries(config.palette ?? {})) document.documentElement.style.setProperty(`--${name}`, value);
const color = (name, dflt) => config.palette?.[name] ?? dflt;
const look = createLook(config);
const INKS = [1, 2, 3, 4, 5].map((i, n) => color(`ink${i}`, ["#222", "#d62828", "#1d70a2", "#2a9d8f", "#f5b700"][n]));

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fill = (s, vars) => String(s ?? "").replace(/\{(\w+)\}/g, (m, key) => (key in vars ? vars[key] : m));

const ui = document.getElementById("ui");
const canvas = document.getElementById("stage");
const g = canvas.getContext("2d");
const socket = io({ auth: { k }, transports: ["polling", "websocket"] });

let state = null;
let stateAt = 0;
let seated = false;
let strokes = [];

socket.on("connect", () => socket.emit("hello", { token }, onHello));
socket.on("connect_error", (e) => showCard(`<div class="big">🔒</div><p>${esc(e.message === "bad-room-key" ? copy.badLink : copy.offline)}</p>`));
socket.on("state", (s) => { state = s; stateAt = performance.now(); render(); });
socket.on("strokes:all", (all) => { strokes = all; });
socket.on("strokes:reset", () => { strokes = []; current = null; });
socket.on("stroke", (s) => strokes.push(s));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !socket.connected) socket.connect();
});

function onHello(res) {
  if (res?.ok) { seated = true; return render(); }
  if (res?.error === "needs-name") renderJoin();
  else if (res?.error === "full") showCard(`<div class="big">🙈</div><p>${esc(copy.full)}</p>`);
}

function showCard(html) {
  ui.classList.remove("hidden");
  ui.innerHTML = `<div class="card">${html}</div>`;
}

function renderJoin() {
  showCard(`
    <div class="big">${look.html(cast.player ?? "🖍️", esc)}</div>
    <h1>${esc(config.title)}</h1>
    <p class="muted">${esc(config.tagline)}</p>
    <form id="join"><p><input id="name" maxlength="20" autocomplete="nickname" placeholder="${esc(copy.namePlaceholder ?? "Your name")}" /></p><button>${esc(copy.join ?? "Join")}</button></form>${look.creditsHtml(esc)}`);
  const input = document.getElementById("name");
  input.value = store.get("gn:name") ?? "";
  document.getElementById("join").onsubmit = (e) => {
    e.preventDefault();
    if (!input.value.trim()) return input.focus();
    store.set("gn:name", input.value.trim());
    socket.emit("hello", { token, name: input.value.trim() }, onHello);
  };
}

const isHost = () => state?.you && state.you === state.hostId;
const nameOf = (id) => state.players.find((p) => p.id === id)?.name ?? "?";

function scoreList() {
  return `<ul class="list">${[...state.players].filter((p) => p.connected || p.score > 0).sort((a, b) => b.score - a.score)
    .map((p) => `<li class="${p.id === state.you ? "me" : ""}"><span>${p.id === state.hostId ? "👑 " : ""}${esc(p.name)}</span><b>${p.score}</b></li>`).join("")}</ul>`;
}

let lastHtml = "";
function render() {
  if (!state || !seated) return;
  if (state.phase === "draw") return startBoard();
  stopBoard();
  let html = "";
  const connected = state.players.filter((p) => p.connected);
  if (state.phase === "lobby") {
    html = `
      <div class="big">${look.html(cast.player ?? "🖍️", esc)}</div>
      <h1>${esc(config.title)}</h1>
      <p class="muted">${esc(config.tagline)}</p>
      <p>${esc(copy.howTo)}</p>
      <ul class="list">${connected.map((p) => `<li class="${p.id === state.you ? "me" : ""}"><span>${p.id === state.hostId ? "👑 " : ""}${esc(p.name)}</span>${isHost() && p.id !== state.you ? `<button class="x ghost" data-kick="${esc(p.id)}">${esc(copy.remove ?? "Remove")}</button>` : ""}</li>`).join("")}</ul>
      ${connected.length < 2 ? `<p class="muted">${esc(copy.needMore)}</p>` : isHost() ? `<button id="start">${esc(copy.start ?? "Start")}</button>` : `<p class="muted">${esc(copy.waiting)}</p>`}
      ${look.creditsHtml(esc)}`;
  } else if (state.phase === "reveal" && state.lastReveal) {
    const r = state.lastReveal;
    html = `
      <p class="muted">${esc(fill(copy.turnOf, { n: state.turn, total: state.turns }))}</p>
      <h1>${esc(fill(copy.reveal ?? "It was: {word}", { word: r.word }))}</h1>
      <p>${look.html(cast.drawer ?? "🎨", esc)} ${esc(nameOf(r.drawerId))}</p>
      ${r.results.some((x) => x.correct) ? "" : `<p>${esc(copy.nobody)}</p>`}
      <ul class="list">${r.results.map((x) => `<li><span>${esc(x.correct ? cast.correct ?? "✅" : cast.wrong ?? "❌")} ${esc(x.name)}</span><span class="pill">${x.correct ? `${(x.ms / 1000).toFixed(1)}s` : esc(copy.missedIt)}</span></li>`).join("")}</ul>
      <h2>${esc(copy.totals ?? "Scores")}</h2>${scoreList()}
      ${isHost() ? `<button class="ghost" id="skip">${esc(copy.skip ?? "Skip")}</button>` : ""}`;
  } else if (state.phase === "over") {
    const f = state.final ?? { standings: [], awards: [] };
    html = `
      <div class="big">🏆</div>
      <h1>${esc(copy.gameOver)}</h1>
      ${f.standings[0] ? `<p>${esc(fill(copy.winnerLine, { name: f.standings[0].name }))}</p>` : ""}
      <ul class="list">${f.standings.map((s) => `<li class="${s.playerId === state.you ? "me" : ""}"><span>${["🥇", "🥈", "🥉"][s.rank - 1] ?? `#${s.rank}`} ${esc(s.name)}</span><b>${s.score}</b></li>`).join("")}</ul>
      ${f.awards.filter((a) => a.key !== "winner").map((a) => `<p><b>${esc(a.label)}:</b> ${esc(a.name)} <span class="pill">(${esc(a.detail)})</span></p>`).join("")}
      ${isHost() ? `<button id="start">${esc(copy.playAgain)}</button>` : `<p class="muted">${esc(copy.waitingAgain)}</p>`}
      ${state.resultsUrl ? `<a class="btn" href="${esc(state.resultsUrl)}">${esc(copy.seeResults)}</a>` : ""}`;
  }
  if (html !== lastHtml) {
    lastHtml = html;
    showCard(html);
    document.getElementById("start")?.addEventListener("click", () => socket.emit("start"));
    document.getElementById("skip")?.addEventListener("click", () => socket.emit("skip"));
    for (const b of ui.querySelectorAll("[data-kick]")) b.onclick = () => socket.emit("kick", { id: b.dataset.kick });
  }
}

// ---- the board ----------------------------------------------------------------------------

let W = 0, H = 0, dpr = 1;
let running = false;
let current = null; // stroke being drawn by me
let ink = 0;
const BRUSH = 10;

function resize() {
  dpr = Math.min(3, window.devicePixelRatio || 1);
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
}
window.addEventListener("resize", resize);
resize();

/** Square drawing board below the header; controls under it. */
function layout() {
  const top = 84;
  const controlsH = 150;
  const size = Math.max(120, Math.min(W - 24, H - top - controlsH - 16));
  return { x: (W - size) / 2, y: top, size, controlsY: top + size + 14 };
}

function controls() {
  const L = layout();
  if (state.you === state.drawerId) {
    const n = INKS.length + 1;
    const s = Math.min(56, (W - 32) / n - 8);
    return [...INKS.map((c, i) => ({ kind: "ink", i, c })), { kind: "clear" }].map((b, i) => ({ ...b, x: (W - n * (s + 8)) / 2 + i * (s + 8) + 4, y: L.controlsY, w: s, h: s }));
  }
  const bw = (Math.min(W, 520) - 40) / 2;
  const ox = (W - (bw * 2 + 8)) / 2;
  return (state.options ?? []).map((o, i) => ({ kind: "option", o, x: ox + (i % 2) * (bw + 8), y: L.controlsY + Math.floor(i / 2) * 64, w: bw, h: 56 }));
}

const toBoard = (px, py) => {
  const L = layout();
  return [Math.round(((px - L.x) / L.size) * 1000), Math.round(((py - L.y) / L.size) * 1000)];
};
const inBoard = (px, py) => {
  const L = layout();
  return px >= L.x && px <= L.x + L.size && py >= L.y && py <= L.y + L.size;
};

function onDown(e) {
  e.preventDefault();
  const [px, py] = [e.clientX, e.clientY];
  for (const b of controls()) {
    if (px < b.x || px > b.x + b.w || py < b.y || py > b.y + b.h) continue;
    if (b.kind === "ink") ink = b.i;
    if (b.kind === "clear") socket.emit("clear");
    if (b.kind === "option" && !state.myGuess) socket.emit("guess", { choice: b.o });
    try { navigator.vibrate?.(8); } catch {}
    return;
  }
  if (state.you === state.drawerId && inBoard(px, py)) {
    canvas.setPointerCapture?.(e.pointerId);
    current = { c: ink, w: BRUSH, p: toBoard(px, py) };
  }
}
function onMove(e) {
  e.preventDefault();
  if (!current) return;
  const [x, y] = toBoard(e.clientX, e.clientY).map((v) => Math.max(0, Math.min(1000, v)));
  const p = current.p;
  // Skip points closer than ~1% of the board: smaller messages, same look.
  if (Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) < 8) return;
  p.push(x, y);
  // Long strokes go out in pieces so watchers see them appear.
  if (p.length >= 60) {
    const sent = { ...current, p: [...p] };
    strokes.push(sent);
    socket.emit("stroke", sent);
    current = { ...current, p: p.slice(-2) };
  }
}
function onUp(e) {
  e.preventDefault();
  if (!current) return;
  if (current.p.length === 2) current.p.push(current.p[0] + 1, current.p[1]); // a dot
  strokes.push(current);
  socket.emit("stroke", current);
  current = null;
}

function startBoard() {
  ui.classList.add("hidden");
  lastHtml = "";
  if (running) return;
  running = true;
  canvas.addEventListener("pointerdown", onDown, { passive: false });
  canvas.addEventListener("pointermove", onMove, { passive: false });
  canvas.addEventListener("pointerup", onUp, { passive: false });
  canvas.addEventListener("pointercancel", onUp, { passive: false });
  requestAnimationFrame(frame);
}

function stopBoard() {
  if (!running) return;
  running = false;
  current = null;
  canvas.removeEventListener("pointerdown", onDown);
  canvas.removeEventListener("pointermove", onMove);
  canvas.removeEventListener("pointerup", onUp);
  canvas.removeEventListener("pointercancel", onUp);
  idleLoop();
}

/** Lobby/reveal/results: the themed background keeps moving behind the screens. */
let idleRaf = 0;
function idleLoop() {
  cancelAnimationFrame(idleRaf);
  const step = (t) => {
    if (running) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    look.drawBackground(g, t / 1000, W, H);
    idleRaf = requestAnimationFrame(step);
  };
  idleRaf = requestAnimationFrame(step);
}

function text(str, x, y, size, col = color("text", "#222"), align = "center", weight = 800) {
  g.font = `${weight} ${size}px ${look.font}`;
  g.fillStyle = col;
  g.textAlign = align;
  g.textBaseline = "middle";
  g.fillText(str, x, y);
}

function drawStroke(s, L) {
  const p = s.p;
  g.strokeStyle = INKS[s.c] ?? INKS[0];
  g.lineWidth = (s.w / 1000) * L.size;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.beginPath();
  g.moveTo(L.x + (p[0] / 1000) * L.size, L.y + (p[1] / 1000) * L.size);
  for (let i = 2; i < p.length; i += 2) g.lineTo(L.x + (p[i] / 1000) * L.size, L.y + (p[i + 1] / 1000) * L.size);
  g.stroke();
}

function frame() {
  if (!running) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  look.drawBackground(g, performance.now() / 1000, W, H);
  const L = layout();
  const drawing = state.you === state.drawerId;
  const left = Math.max(0, Math.ceil((state.msLeft - (performance.now() - stateAt)) / 1000));

  // Header: what's happening + timer.
  text(fill(copy.turnOf, { n: state.turn, total: state.turns }), W / 2, 22, 13, color("muted", "#7a6650"), "center", 600);
  if (drawing) {
    text(copy.yourTurn ?? "Draw:", W / 2 - 4, 50, 17, color("muted", "#7a6650"), "right", 600);
    text(state.word ?? "", W / 2 + 4, 50, 24, color("accent", "#ff6b35"), "left");
  } else {
    text(fill(copy.isDrawing, { name: nameOf(state.drawerId) }), W / 2, 50, 20);
  }
  text(`${left}s`, W - 16, 22, 18, left <= 10 ? color("danger", "#d62828") : color("text", "#222"), "right");

  // Board.
  g.fillStyle = color("paper", "#fff");
  g.shadowColor = "rgba(0,0,0,.15)";
  g.shadowBlur = 12;
  g.fillRect(L.x, L.y, L.size, L.size);
  g.shadowBlur = 0;
  g.save();
  g.beginPath();
  g.rect(L.x, L.y, L.size, L.size);
  g.clip();
  for (const s of strokes) drawStroke(s, L);
  if (current) drawStroke(current, L);
  g.restore();

  // Controls.
  for (const b of controls()) {
    if (b.kind === "ink") {
      g.fillStyle = b.c;
      g.beginPath();
      g.arc(b.x + b.w / 2, b.y + b.h / 2, b.w / 2 - (b.i === ink ? 0 : 6), 0, Math.PI * 2);
      g.fill();
      if (b.i === ink) { g.strokeStyle = color("text", "#222"); g.lineWidth = 3; g.stroke(); }
    } else if (b.kind === "clear") {
      g.fillStyle = color("surface", "#ffe7c2");
      g.fillRect(b.x, b.y, b.w, b.h);
      text("🧽", b.x + b.w / 2, b.y + b.h / 2 - 6, 22);
      text(copy.clear ?? "Clear", b.x + b.w / 2, b.y + b.h - 10, 11, color("muted", "#7a6650"), "center", 600);
    } else {
      const mine = state.myGuess === b.o;
      g.globalAlpha = state.myGuess && !mine ? 0.4 : 1;
      g.fillStyle = mine ? color("accent", "#ff6b35") : color("surface", "#ffe7c2");
      g.fillRect(b.x, b.y, b.w, b.h);
      text(b.o, b.x + b.w / 2, b.y + b.h / 2, 18, mine ? "#fff" : color("text", "#222"), "center", 700);
      g.globalAlpha = 1;
    }
  }
  if (!drawing) {
    const status = state.myGuess ? `${cast.waiting ?? "🤔"} ${copy.guessed ?? "Locked in!"}` : copy.pickOne ?? "What is it?";
    text(status, W / 2, L.controlsY + 136, 15, color("muted", "#7a6650"), "center", 600);
  }
  // Who has guessed so far (not whether they were right).
  const done = state.players.filter((p) => p.guessed).map((p) => p.name.slice(0, 8));
  if (done.length) text(`✋ ${done.join(" · ")}`, W / 2, L.y + L.size - 14, 12, color("muted", "#7a6650"), "center", 600);
  requestAnimationFrame(frame);
}

idleLoop();
