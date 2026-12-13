// Game Night arcade shell: join, lobby, round intros, the canvas loop + HUD, results.
// The mini-game itself is ./game.js; all wording/colors/emoji come from /config.json.
import game from "./game.js";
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
const tuning = config.tuning ?? {};
document.title = `${config.title} · Game Night`;
for (const [name, value] of Object.entries(config.palette ?? {})) document.documentElement.style.setProperty(`--${name}`, value);
const color = (name, dflt) => config.palette?.[name] ?? dflt;
const look = createLook(config);

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fill = (s, vars) => String(s ?? "").replace(/\{(\w+)\}/g, (m, key) => (key in vars ? vars[key] : m));

const ui = document.getElementById("ui");
const canvas = document.getElementById("stage");
const g = canvas.getContext("2d");
const socket = io({ auth: { k }, transports: ["polling", "websocket"] });

let state = null;
let stateAt = 0;
let seated = false;
let askedName = false;

socket.on("connect", () => socket.emit("hello", { token }, onHello));
socket.on("connect_error", (e) => showCard(`<div class="big">🔒</div><p>${esc(e.message === "bad-room-key" ? copy.badLink ?? "This link has expired. Ask for a new one in the chat." : copy.offline ?? "Can't reach the game. Retrying…")}</p>`));
socket.on("state", (s) => {
  state = s;
  stateAt = performance.now();
  render();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !socket.connected) socket.connect();
});

function onHello(res) {
  if (res?.ok) { seated = true; render(); return; }
  if (res?.error === "needs-name") { askedName = true; renderJoin(); }
  else if (res?.error === "full") showCard(`<div class="big">🙈</div><p>${esc(copy.full ?? "This game is full.")}</p>`);
}

// ---- HTML screens ----------------------------------------------------------------------

function showCard(html) {
  ui.classList.remove("hidden");
  ui.innerHTML = `<div class="card">${html}</div>`;
}

function renderJoin() {
  showCard(`
    <div class="big">${look.html(cast.player ?? "🎮", esc)}</div>
    <h1>${esc(config.title)}</h1>
    <p class="muted">${esc(config.tagline)}</p>
    <form id="join"><p><input id="name" maxlength="20" autocomplete="nickname" placeholder="${esc(copy.namePlaceholder ?? "Your name")}" /></p><button>${esc(copy.join ?? "Join")}</button></form>${look.creditsHtml(esc)}`);
  const input = document.getElementById("name");
  input.value = store.get("gn:name") ?? "";
  document.getElementById("join").onsubmit = (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) return input.focus();
    store.set("gn:name", name);
    socket.emit("hello", { token, name }, onHello);
  };
}

const me = () => state?.players.find((p) => p.id === state.you);
const isHost = () => state?.you && state.you === state.hostId;
const connected = () => state.players.filter((p) => p.connected);

function playerList(scoreKey) {
  const rows = [...state.players]
    .filter((p) => p.connected || (scoreKey && p[scoreKey] > 0))
    .sort((a, b) => (scoreKey ? b[scoreKey] - a[scoreKey] : 0));
  return `<ul class="list">${rows
    .map((p) => `<li class="${p.id === state.you ? "me" : ""}"><span>${p.id === state.hostId ? "👑 " : ""}${esc(p.name)}${p.connected ? "" : ' <span class="pill">(away)</span>'}</span>${scoreKey ? `<b>${p[scoreKey]}</b>` : isHost() && p.id !== state.you ? `<button class="x ghost" data-kick="${esc(p.id)}">${esc(copy.remove ?? "Remove")}</button>` : ""}</li>`)
    .join("")}</ul>`;
}

function bindKick() {
  for (const b of ui.querySelectorAll("[data-kick]")) b.onclick = () => socket.emit("kick", { id: b.dataset.kick });
}

let lastScreen = "";
function render() {
  if (!state || !seated) return;
  if (state.phase === "play" && me()?.playing) return startPlay();
  stopPlay();
  const solo = connected().length <= 1;
  const vars = { n: state.round, total: state.rounds, name: me()?.name ?? "" };
  let html = "";
  if (state.phase === "lobby") {
    html = `
      <div class="big">${look.html(cast.player ?? "🎮", esc)}</div>
      <h1>${esc(config.title)}</h1>
      <p class="muted">${esc(config.tagline)}</p>
      <p>${esc(copy.howTo ?? "")}</p>
      ${playerList()}
      ${isHost() ? `<button id="start">${esc(solo ? copy.startSolo ?? copy.start ?? "Start" : copy.start ?? "Start")}</button>${solo ? `<p class="pill">${esc(copy.inviteHint ?? "Friends can join from the same link.")}</p>` : ""}` : `<p class="muted">${esc(copy.waiting ?? "Waiting for the host to start…")}</p>`}
      ${look.creditsHtml(esc)}`;
  } else if (state.phase === "intro") {
    html = `
      <p class="muted">${esc(fill(copy.roundIntro ?? "Round {n} of {total}", vars))}</p>
      <div class="big">${look.html(cast.player ?? "🎮", esc)}</div>
      <p>${esc(copy.howTo ?? "")}</p>
      <div class="count" id="count"></div>
      ${me()?.playing ? "" : `<p class="muted">${esc(copy.lateJoin ?? "You'll jump in next round!")}</p>`}`;
  } else if (state.phase === "play") {
    html = `<div class="big">👀</div><p>${esc(copy.lateJoin ?? "You'll jump in next round!")}</p>${playerList("roundScore")}`;
  } else if (state.phase === "between") {
    html = `
      <h1>${esc(fill(copy.roundResults ?? "Round {n} results", vars))}</h1>
      <ul class="list">${(state.lastRound ?? []).map((r, i) => `<li class="${r.id === state.you ? "me" : ""}"><span>${["🥇", "🥈", "🥉"][i] ?? "•"} ${esc(r.name)}</span><b>${r.score}</b></li>`).join("")}</ul>
      <h2>${esc(copy.totals ?? "Total")}</h2>
      ${playerList("total")}
      <p class="muted">${esc(fill(copy.nextRound ?? "Round {next} starts soon…", { ...vars, next: state.round + 1 }))}</p>
      ${isHost() ? `<button class="ghost" id="skip">${esc(copy.skip ?? "Skip ahead")}</button>` : ""}`;
  } else if (state.phase === "over") {
    const f = state.final ?? { standings: [], awards: [] };
    const top = f.standings[0];
    html = `
      <div class="big">🏆</div>
      <h1>${esc(copy.gameOver ?? "Game over!")}</h1>
      ${top ? `<p>${esc(fill(copy.winnerLine ?? "{name} wins!", { name: top.name }))}</p>` : ""}
      <ul class="list">${f.standings.map((s) => `<li class="${s.playerId === state.you ? "me" : ""}"><span>${["🥇", "🥈", "🥉"][s.rank - 1] ?? `#${s.rank}`} ${esc(s.name)}</span><b>${s.score}</b></li>`).join("")}</ul>
      ${f.awards.filter((a) => a.key !== "winner").map((a) => `<p><b>${esc(a.label)}:</b> ${esc(a.name)} <span class="pill">(${esc(a.detail)})</span></p>`).join("")}
      ${isHost() ? `<button id="start">${esc(copy.playAgain ?? "Play again")}</button>` : `<p class="muted">${esc(copy.waitingAgain ?? "The host can start another game.")}</p>`}
      ${state.resultsUrl ? `<a class="btn" href="${esc(state.resultsUrl)}">${esc(copy.seeResults ?? "See results")}</a>` : ""}`;
  }
  // Don't rebuild the DOM (and lose focus / button presses) when nothing visible changed.
  if (html !== lastScreen) {
    lastScreen = html;
    showCard(html);
    document.getElementById("start")?.addEventListener("click", () => socket.emit("start"));
    document.getElementById("skip")?.addEventListener("click", () => socket.emit("skip"));
    bindKick();
  }
  tickCountdown();
}

function tickCountdown() {
  const el = document.getElementById("count");
  if (!el || state.phase !== "intro") return;
  const left = state.msLeft - (performance.now() - stateAt);
  el.textContent = left > 500 ? String(Math.ceil(left / 1000)) : copy.go ?? "Go!";
  requestAnimationFrame(tickCountdown);
}

// ---- canvas play ---------------------------------------------------------------------------

let play = null; // { round, inst, score, sent, doneSent, last }
let W = 0;
let H = 0;
let dpr = 1;

function resize() {
  dpr = Math.min(3, window.devicePixelRatio || 1);
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  play?.inst.resize?.(W, H);
}
window.addEventListener("resize", resize);
resize();

/** Same seed for everyone in a round, so it's a fair race. */
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HUD_H = 64;

function startPlay() {
  if (play && play.round === state.round) return;
  stopPlay();
  ui.classList.add("hidden");
  lastScreen = "";
  const startScore = me()?.roundScore ?? 0;
  const p = { round: state.round, score: startScore, sent: startScore, doneSent: false, lastSend: 0, inst: null, raf: 0, prev: 0 };
  const api = {
    get w() { return W; },
    get h() { return H; },
    top: HUD_H + 8, // keep important things below the HUD
    config, cast, copy, tuning, color,
    round: state.round,
    rounds: state.rounds,
    solo: connected().length <= 1,
    rng: mulberry32(state.seed),
    get score() { return p.score; },
    add(n) { p.score = Math.max(0, Math.round(p.score + n)); },
    set(n) { p.score = Math.max(0, Math.round(n)); },
    done() {
      if (p.doneSent) return;
      p.doneSent = true;
      socket.emit("done", { round: p.round, value: p.score });
    },
    timeLeft: () => Math.max(0, state.msLeft - (performance.now() - stateAt)) / 1000,
    look,
    emoji(ch, x, y, size, rot = 0) {
      look.drawEmoji(g, ch, x, y, size, rot);
    },
    text(str, x, y, size, col = color("text", "#fff"), align = "center", weight = 800) {
      g.font = `${weight} ${size}px ${look.font}`;
      g.fillStyle = col;
      g.textAlign = align;
      g.textBaseline = "middle";
      g.fillText(str, x, y);
    },
    buzz(ms = 15) { try { navigator.vibrate?.(ms); } catch {} },
  };
  p.inst = game.create(api, g);
  play = p;

  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  p.handlers = {
    pointerdown: (e) => { e.preventDefault(); canvas.setPointerCapture?.(e.pointerId); p.inst.down?.(...pos(e), e.pointerId); },
    pointermove: (e) => { e.preventDefault(); p.inst.move?.(...pos(e), e.pointerId); },
    pointerup: (e) => { e.preventDefault(); p.inst.up?.(...pos(e), e.pointerId); },
    pointercancel: (e) => p.inst.up?.(...pos(e), e.pointerId),
  };
  for (const [ev, fn] of Object.entries(p.handlers)) canvas.addEventListener(ev, fn, { passive: false });

  const frame = (t) => {
    if (play !== p) return;
    const dt = p.prev ? Math.min(0.05, (t - p.prev) / 1000) : 0;
    p.prev = t;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    look.drawBackground(g, t / 1000, W, H);
    if (!p.doneSent && api.timeLeft() > 0) p.inst.update(dt, t / 1000);
    p.inst.draw(t / 1000);
    hud(api);
    // Score updates: at most 5 per second, only when changed.
    if (p.score !== p.sent && t - p.lastSend > 200 && !p.doneSent) {
      p.sent = p.score;
      p.lastSend = t;
      socket.emit("score", { round: p.round, value: p.score });
    }
    p.raf = requestAnimationFrame(frame);
  };
  p.raf = requestAnimationFrame(frame);
}

function stopPlay() {
  if (!play) return;
  cancelAnimationFrame(play.raf);
  for (const [ev, fn] of Object.entries(play.handlers ?? {})) canvas.removeEventListener(ev, fn);
  if (!play.doneSent && play.score !== play.sent) socket.emit("score", { round: play.round, value: play.score });
  play.inst.end?.();
  play = null;
  idleLoop();
}

/** Between rounds and in the lobby the themed background keeps moving behind the screens. */
let idleRaf = 0;
function idleLoop() {
  cancelAnimationFrame(idleRaf);
  const step = (t) => {
    if (play) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    look.drawBackground(g, t / 1000, W, H);
    idleRaf = requestAnimationFrame(step);
  };
  idleRaf = requestAnimationFrame(step);
}
idleLoop();

function hud(api) {
  const top = 8;
  const y = top + 22;
  const left = Math.ceil(api.timeLeft());
  const timeText = play.doneSent ? copy.finished ?? "Done!" : `${left}s`;
  const timeColor = left <= 5 ? color("danger", "#ff3b30") : color("text", "#fff");
  if (look.hud === "bubble") {
    // Two floating pills, no bar.
    pill(12, top + 4, 96, 40, color("surface", "#1b2733"));
    api.text(String(play.score), 60, y + 2, 24, color("highlight", "#ffc145"));
    pill(W - 92, top + 4, 80, 40, color("surface", "#1b2733"));
    api.text(timeText, W - 52, y + 2, 20, timeColor);
  } else if (look.hud === "ribbon") {
    // An accent band with notched ends.
    g.fillStyle = color("accent", "#ff5a5f");
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(W, 0); g.lineTo(W - 14, HUD_H / 2); g.lineTo(W, HUD_H); g.lineTo(0, HUD_H); g.lineTo(14, HUD_H / 2);
    g.closePath();
    g.fill();
    api.text(String(play.score), 28, y, 28, "#fff", "left");
    api.text(timeText, W - 28, y, 24, "#fff", "right");
  } else {
    g.fillStyle = color("surface", "#1b2733");
    g.globalAlpha = 0.85;
    g.fillRect(0, 0, W, HUD_H);
    g.globalAlpha = 1;
    api.text(String(play.score), 16, y, 28, color("highlight", "#ffc145"), "left");
    api.text(timeText, W - 16, y, 24, timeColor, "right");
  }
  const onBand = look.hud === "ribbon" ? "#fff" : null;
  api.text(fill(copy.roundShort ?? "R{n}/{total}", { n: state.round, total: state.rounds }), W / 2, y - 8, 13, onBand ?? color("muted", "#9aa8b5"), "center", 600);
  // Live mini-leaderboard with 2+ players: top 3 plus you.
  const others = state.players.filter((p) => p.playing);
  if (others.length > 1) {
    const rows = others.map((p) => ({ name: p.name, score: p.id === state.you ? play.score : p.roundScore, me: p.id === state.you })).sort((a, b) => b.score - a.score);
    const shown = rows.slice(0, 3);
    if (!shown.some((r) => r.me)) shown.push(rows.find((r) => r.me));
    const line = shown.filter(Boolean).map((r) => `${rows.indexOf(r) + 1}. ${r.name.slice(0, 8)} ${r.score}`).join("  ·  ");
    api.text(line, W / 2, y + 22, 13, onBand ?? color("text", "#fff"), "center", 600);
  } else {
    api.text(config.title, W / 2, y + 10, 15, onBand ?? color("text", "#fff"), "center", 700);
  }
}

function pill(x, y, w, h, fillColor) {
  g.fillStyle = fillColor;
  g.globalAlpha = 0.9;
  g.beginPath();
  g.roundRect ? g.roundRect(x, y, w, h, h / 2) : g.rect(x, y, w, h);
  g.fill();
  g.globalAlpha = 1;
}
