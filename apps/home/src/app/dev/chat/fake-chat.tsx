"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface Member {
  id: string;
  name: string;
  handle: string;
}
interface Msg {
  id: string;
  direction: "inbound" | "outbound";
  sender: string;
  parts: { type: string; value: string }[];
  reactions: string[];
  createdAt: number;
}
interface Data {
  chats: { id: string; name: string }[];
  members: Member[];
  messages: Msg[];
}

const QUICK = ["/play", "/gamenight tomorrow 8pm", "/scores", "/help", "/mute", "let's play", "STOP"];

export function FakeChat() {
  const [chatId, setChatId] = useState<string | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [memberId, setMemberId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const lastCount = useRef(0);

  const load = useCallback(async () => {
    const res = await fetch(`/api/dev/fake${chatId ? `?chatId=${chatId}` : ""}`, { cache: "no-store" });
    const d = (await res.json()) as Data;
    setData(d);
    setChatId((c) => c ?? d.chats[0]!.id);
    setMemberId((m) => m ?? d.members[0]!.id);
  }, [chatId]);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 1000);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (data && data.messages.length !== lastCount.current) {
      lastCount.current = data.messages.length;
      bottom.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [data]);

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch("/api/dev/fake", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId, ...body }) });
    const json = (await res.json()) as { status?: number; body?: string; error?: string };
    setStatus(json.error ? `error: ${json.error}` : json.status ? `webhook → ${json.status}` : null);
    void load();
  };

  const send = async (t: string) => {
    if (!t.trim()) return;
    setText("");
    await post({ action: "send", memberId, text: t });
  };

  if (!data || !chatId) return <main>Loading…</main>;
  const me = data.members.find((m) => m.id === memberId);

  return (
    <main style={{ maxWidth: 720, display: "flex", flexDirection: "column", height: "100dvh", paddingBottom: 12 }}>
      <header style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
        <strong style={{ marginRight: "auto" }}>💬 Fake chat (dev)</strong>
        <select value={chatId} onChange={(e) => { lastCount.current = 0; setChatId(e.target.value); }} style={sel}>
          {data.chats.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        <button style={btn} onClick={() => confirm("Clear this transcript?") && post({ action: "reset" })}>Clear</button>
      </header>
      <p className="muted" style={{ fontSize: ".8rem" }}>
        Simulated iMessage group. Messages go through signed Linq-format webhooks into the real bot; replies come back through the Linq SDK pointed at a local stand-in. {status}
      </p>

      <div className="card" style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
        {data.messages.length === 0 && <p className="muted">No messages yet. Pick a member below and say /play.</p>}
        {data.messages.map((m) => {
          const bot = m.direction === "outbound";
          return (
            <div key={m.id} style={{ alignSelf: bot ? "flex-start" : "flex-end", maxWidth: "82%" }}>
              <div style={{ fontSize: ".7rem", color: "var(--muted)", margin: "0 6px 2px", textAlign: bot ? "left" : "right" }}>{m.sender}</div>
              {m.parts.map((p, i) =>
                p.type === "link" ? (
                  <a key={i} href={p.value} target="_blank" rel="noreferrer" style={{ ...bubble(bot), display: "block", textDecoration: "none" }}>
                    <div style={{ fontWeight: 700 }}>🎄 Game Night</div>
                    <div style={{ fontSize: ".8rem", wordBreak: "break-all" }}>{p.value}</div>
                  </a>
                ) : (
                  <div key={i} style={{ ...bubble(bot), whiteSpace: "pre-wrap" }}>{p.value}</div>
                ),
              )}
              <div style={{ display: "flex", gap: 6, alignItems: "center", margin: "2px 6px", fontSize: ".75rem", justifyContent: bot ? "flex-start" : "flex-end" }}>
                {m.reactions.length > 0 && <span>👍 {m.reactions.join(", ")}</span>}
                {bot && me && (
                  <button
                    style={{ ...btn, padding: "2px 8px", minHeight: 0 }}
                    onClick={() => post({ action: "react", memberId, messageId: m.id, added: !m.reactions.includes(me.name) })}
                  >
                    {m.reactions.includes(me.name) ? "un-👍" : "👍"} as {me.name}
                  </button>
                )}
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "10px 0 6px" }}>
        {QUICK.map((q) => (
          <button key={q} style={btn} onClick={() => send(q)}>{q}</button>
        ))}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void send(text); }} style={{ display: "flex", gap: 6 }}>
        <select value={memberId ?? ""} onChange={(e) => setMemberId(e.target.value)} style={sel}>
          {data.members.map((m) => (
            <option key={m.id} value={m.id}>{m.name}</option>
          ))}
        </select>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Message as ${me?.name}…`} style={{ flex: 1, ...sel }} />
        <button style={{ ...btn, background: "var(--accent)", color: "#fff", borderColor: "var(--accent)" }}>Send</button>
      </form>
    </main>
  );
}

const sel: React.CSSProperties = { font: "inherit", padding: "10px 12px", borderRadius: 12, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)" };
const btn: React.CSSProperties = { ...sel, cursor: "pointer", fontSize: ".85rem" };
const bubble = (bot: boolean): React.CSSProperties => ({
  padding: "9px 13px",
  borderRadius: 18,
  background: bot ? "var(--surface)" : "#1f7aec",
  color: bot ? "var(--text)" : "#fff",
  border: bot ? "1px solid var(--border)" : "none",
  marginBottom: 3,
});
