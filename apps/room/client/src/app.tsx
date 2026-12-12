import { useState } from "preact/hooks";
import type { WsiView } from "@gamenight/shared";
import { useConnection, type Connection } from "./net";
import { store } from "./storage";
import { WhoSaidIt } from "./whoSaidIt";

export function App() {
  const conn = useConnection();

  if (conn.kicked) return <Notice emoji="👋" title="You've been removed" body={conn.kicked} />;
  if (conn.fatal) return <Notice emoji="🔒" title="Can't join" body={conn.fatal} />;
  if (!conn.state) {
    return (
      <Notice
        emoji="🎄"
        title="Game Night"
        body={conn.status === "offline" ? "Can't reach the room. Retrying…" : "Connecting…"}
      />
    );
  }

  const view = conn.state.view as WsiView;
  return (
    <main>
      {conn.status !== "online" && <div class="banner">Reconnecting…</div>}
      {!conn.joined ? (
        <Join conn={conn} view={view} />
      ) : conn.state.kind === "who-said-it" ? (
        <WhoSaidIt conn={conn} view={view} />
      ) : (
        <Notice emoji="🚧" title="Unknown game" body={conn.state.kind} />
      )}
    </main>
  );
}

function Join({ conn, view }: { conn: Connection; view: WsiView }) {
  const [name, setName] = useState(() => store.get("gn:name") ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const started = view.phase !== "lobby";

  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    const res = await conn.join(name.trim());
    setBusy(false);
    if (!res.ok) setError(res.error ?? "Couldn't join.");
  };

  return (
    <section class="stack center">
      <div class="hero">🎄</div>
      <h1>Who Said It?</h1>
      <p class="muted">Theme: <strong>{view.theme}</strong></p>
      {started && !conn.needsName ? (
        <p>Joining…</p>
      ) : started ? (
        <p class="card">This game already started. You can watch the next one from the group chat link.</p>
      ) : (
        <form class="stack" onSubmit={submit}>
          <label class="label" for="name">Your name</label>
          <input
            id="name"
            value={name}
            maxLength={20}
            autoComplete="nickname"
            autoCapitalize="words"
            placeholder="What the group calls you"
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
          <button class="primary" disabled={busy || !name.trim()}>
            {busy ? "Joining…" : "Join game"}
          </button>
          {error && <p class="error">{error}</p>}
          <p class="fine">No account needed. We only keep the name you type here.</p>
        </form>
      )}
    </section>
  );
}

export function Notice({ emoji, title, body }: { emoji: string; title: string; body: string }) {
  return (
    <main>
      <section class="stack center">
        <div class="hero">{emoji}</div>
        <h1>{title}</h1>
        <p class="muted">{body}</p>
      </section>
    </main>
  );
}
