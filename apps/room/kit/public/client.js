// Starter client: token + join key + reconnect. Replace the render() with the real game UI.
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

// Title, colors, emoji and wording come from the server's game.config.json.
const config = await (await fetch("/config.json")).json();
document.title = `${config.title} · Game Night`; // every game keeps the Game Night brand in its tab
for (const [name, value] of Object.entries(config.palette ?? {})) document.documentElement.style.setProperty(`--${name}`, value);

const socket = io({ auth: { k }, transports: ["polling", "websocket"] });
const app = document.getElementById("app");
let state = null;

socket.on("connect", () => socket.emit("hello", { token }, (res) => { if (!res.ok && res.error === "needs-name") renderJoin(); }));
socket.on("state", (s) => { state = s; render(); });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !socket.connected) socket.connect();
});

function renderJoin() {
  app.innerHTML = `<h1>${config.cast?.player ?? ""} ${config.title}</h1><p>${config.tagline}</p><form id="f"><input id="n" maxlength="20" placeholder="Your name" /><p><button>${config.copy?.join ?? "Join"}</button></p></form>`;
  document.getElementById("f").onsubmit = (e) => {
    e.preventDefault();
    socket.emit("hello", { token, name: document.getElementById("n").value }, () => {});
  };
}

function render() {
  if (!state?.you) return;
  app.innerHTML = `<h1>Lobby</h1><ul>${state.players.map((p) => `<li>${p.name}${p.id === state.hostId ? " (host)" : ""}</li>`).join("")}</ul>`;
}
