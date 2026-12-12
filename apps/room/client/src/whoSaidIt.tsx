import { useState } from "preact/hooks";
import type { WsiView } from "@gamenight/shared";
import { useCountdown, type Connection } from "./net";

type Props = { conn: Connection; view: WsiView };

const IDEAS: Record<string, string[]> = {
  default: ["Something you'd never say out loud", "Your most unpopular opinion", "A tiny confession"],
};

export function WhoSaidIt({ conn, view }: Props) {
  const [error, setError] = useState<string | null>(null);
  const act = async (action: { type: string } & Record<string, unknown>) => {
    const res = await conn.send(action);
    setError(res.ok ? null : (res.error ?? "Something went wrong."));
    return res.ok;
  };

  const screen = (() => {
    switch (view.phase) {
      case "lobby":
        return <Lobby view={view} act={act} />;
      case "vote":
        return <Vote view={view} act={act} conn={conn} />;
      case "reveal":
        return <Reveal view={view} conn={conn} act={act} />;
      case "funniest":
        return <Funniest view={view} act={act} conn={conn} />;
      case "results":
        return <Results view={view} resultsUrl={conn.state?.resultsUrl ?? null} />;
    }
  })();

  return (
    <>
      {screen}
      {error && (
        <p class="toast" role="alert" onClick={() => setError(null)}>
          {error}
        </p>
      )}
    </>
  );
}

type Act = (a: { type: string } & Record<string, unknown>) => Promise<boolean>;

function Lobby({ view, act }: { view: WsiView; act: Act }) {
  const [draft, setDraft] = useState("");
  const [editingTheme, setEditingTheme] = useState(false);
  const [theme, setTheme] = useState(view.theme);
  const me = view.you!;
  const host = view.players.find((p) => p.isHost);
  const canAdd = me.lines.length < view.rules.linesMax;
  const needed = Math.max(0, view.rules.linesMin - me.lines.length);

  const addLine = async (e: Event) => {
    e.preventDefault();
    if (await act({ type: "submitLine", text: draft })) setDraft("");
  };

  return (
    <section class="stack">
      <header class="stack tight">
        <p class="eyebrow">Who Said It? · Lobby</p>
        {editingTheme ? (
          <form
            class="row"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await act({ type: "setTheme", theme })) setEditingTheme(false);
            }}
          >
            <input value={theme} maxLength={view.rules.themeMaxLen} onInput={(e) => setTheme((e.target as HTMLInputElement).value)} />
            <button class="small">Save</button>
          </form>
        ) : (
          <h1 onClick={() => me.isHost && setEditingTheme(true)}>
            {view.theme} {me.isHost && <span class="edit">✎</span>}
          </h1>
        )}
        <p class="muted">
          Write {view.rules.linesMin}–{view.rules.linesMax} short lines on the theme. They stay anonymous until the reveal.
        </p>
      </header>

      <div class="card stack tight">
        <p class="label">Your lines ({me.lines.length}/{view.rules.linesMax})</p>
        {me.lines.map((l) => (
          <div class="line" key={l.id}>
            <span>“{l.text}”</span>
            <button class="ghost" aria-label="Remove line" onClick={() => act({ type: "removeLine", lineId: l.id })}>
              ✕
            </button>
          </div>
        ))}
        {canAdd && (
          <form class="stack tight" onSubmit={addLine}>
            <textarea
              rows={2}
              maxLength={view.rules.lineMaxLen}
              value={draft}
              placeholder={IDEAS.default![me.lines.length % 3]}
              onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
            />
            <button class="primary" disabled={!draft.trim()}>
              Add line
            </button>
          </form>
        )}
        {needed > 0 && <p class="fine">{needed} more to be ready.</p>}
      </div>

      <div class="card stack tight">
        <p class="label">Players ({view.players.length})</p>
        {view.players.map((p) => (
          <div class="player" key={p.id}>
            <span class={p.connected ? "" : "offline"}>
              {p.lineCount >= view.rules.linesMin ? "✅" : "✍️"} {p.name}
              {p.isHost && <span class="tag">host</span>}
              {p.id === me.id && <span class="tag">you</span>}
            </span>
            {me.isHost && p.id !== me.id && (
              <button class="ghost" aria-label={`Remove ${p.name}`} onClick={() => confirm(`Remove ${p.name}?`) && act({ type: "kick", targetId: p.id })}>
                ✕
              </button>
            )}
          </div>
        ))}
      </div>

      {me.isHost ? (
        <div class="sticky stack tight">
          <button class="primary big" disabled={!view.canStart} onClick={() => act({ type: "start" })}>
            Start game
          </button>
          {view.startBlocker && <p class="fine center">{view.startBlocker}</p>}
        </div>
      ) : (
        <p class="muted center">Waiting for {host?.name ?? "the host"} to start…</p>
      )}
    </section>
  );
}

function Timer({ deadline, conn, total }: { deadline: number | null; conn: Connection; total: number }) {
  const left = useCountdown(deadline, conn.clockOffset);
  if (left === null) return null;
  const pct = Math.min(100, (left * 1000 * 100) / total);
  return (
    <div class="timer" aria-label={`${left} seconds left`}>
      <div class="bar" style={{ width: `${pct}%` }} />
      <span>{left}s</span>
    </div>
  );
}

function HostSkip({ view, act, label }: { view: WsiView; act: Act; label: string }) {
  if (!view.you?.isHost) return null;
  return (
    <button class="ghost small center" onClick={() => act({ type: "skip" })}>
      {label}
    </button>
  );
}

function Vote({ view, act, conn }: { view: WsiView; act: Act; conn: Connection }) {
  const r = view.round!;
  return (
    <section class="stack">
      <p class="eyebrow">Round {r.index + 1} of {r.total}</p>
      <Timer deadline={view.deadline} conn={conn} total={view.timing.voteMs} />
      <blockquote class="quote">“{r.line.text}”</blockquote>
      {r.isYourLine ? (
        <p class="card center">This one's yours 🤫 Keep a straight face.</p>
      ) : (
        <>
          <p class="label">Who said it?</p>
          <div class="grid">
            {r.suspects.map((s) => (
              <button
                key={s.id}
                class={r.yourVote === s.id ? "choice selected" : "choice"}
                onClick={() => act({ type: "vote", suspectId: s.id })}
              >
                {s.name}
              </button>
            ))}
          </div>
        </>
      )}
      <p class="fine center">
        {r.votedCount}/{r.eligibleCount} voted
      </p>
      <HostSkip view={view} act={act} label="Skip to reveal" />
    </section>
  );
}

function Reveal({ view, conn, act }: { view: WsiView; conn: Connection; act: Act }) {
  const r = view.round!;
  const rv = view.reveal!;
  const mine = rv.votes.find((v) => v.voterName === view.you?.name);
  return (
    <section class="stack">
      <p class="eyebrow">Round {r.index + 1} of {r.total}</p>
      <blockquote class="quote small">“{r.line.text}”</blockquote>
      <h1 class="center">It was {rv.authorId === view.you?.id ? "you" : rv.authorName}!</h1>
      <p class="center">
        {r.isYourLine
          ? rv.fooled > 0
            ? `You fooled ${rv.fooled} 😈 +${rv.fooled}`
            : "Everyone saw right through you."
          : mine
            ? mine.correct
              ? "You got it! +1"
              : "Fooled! 🙈"
            : "You didn't vote."}
      </p>
      <div class="card stack tight">
        {rv.votes.map((v) => (
          <div class="player" key={v.voterName}>
            <span>{v.voterName}</span>
            <span>
              {v.suspectName} {v.correct ? "✅" : "❌"}
            </span>
          </div>
        ))}
        {rv.votes.length === 0 && <p class="muted">Nobody voted.</p>}
      </div>
      <Scoreboard view={view} />
      <Timer deadline={view.deadline} conn={conn} total={view.timing.revealMs} />
      <HostSkip view={view} act={act} label="Next" />
    </section>
  );
}

function Funniest({ view, act, conn }: { view: WsiView; act: Act; conn: Connection }) {
  const f = view.funniest!;
  return (
    <section class="stack">
      <p class="eyebrow">Last vote</p>
      <h1>Funniest line?</h1>
      <Timer deadline={view.deadline} conn={conn} total={view.timing.finalVoteMs} />
      <div class="stack tight">
        {f.lines.map((l) => (
          <button
            key={l.id}
            disabled={l.mine}
            class={f.yourVote === l.id ? "choice wide selected" : "choice wide"}
            onClick={() => act({ type: "voteFunniest", lineId: l.id })}
          >
            “{l.text}” {l.mine && <span class="tag">yours</span>}
          </button>
        ))}
      </div>
      <p class="fine center">
        {f.votedCount}/{f.eligibleCount} voted
      </p>
      <HostSkip view={view} act={act} label="Finish" />
    </section>
  );
}

function Scoreboard({ view }: { view: WsiView }) {
  const rows = view.players.slice().sort((a, b) => b.score - a.score);
  return (
    <div class="card stack tight">
      {rows.map((p) => (
        <div class="player" key={p.id}>
          <span>{p.name}</span>
          <strong>{p.score}</strong>
        </div>
      ))}
    </div>
  );
}

function Results({ view, resultsUrl }: { view: WsiView; resultsUrl: string | null }) {
  const s = view.summary!;
  return (
    <section class="stack">
      <div class="hero">🏆</div>
      <h1 class="center">{s.awards.find((a) => a.key === "winner")?.name ?? "Game over"}</h1>
      <div class="card stack tight">
        {s.standings.map((r) => (
          <div class="player" key={r.playerId}>
            <span>
              {r.rank}. {r.name}
            </span>
            <strong>{r.score}</strong>
          </div>
        ))}
      </div>
      {s.bestLine && (
        <div class="card stack tight">
          <p class="label">😂 Funniest line</p>
          <p>“{s.bestLine.text}”</p>
          <p class="fine">— {s.bestLine.author}</p>
        </div>
      )}
      <div class="card stack tight">
        {s.awards
          .filter((a) => a.key !== "winner")
          .map((a) => (
            <div class="player" key={a.key}>
              <span>{a.label}</span>
              <span>
                <strong>{a.name}</strong> <span class="fine">{a.detail}</span>
              </span>
            </div>
          ))}
      </div>
      <p class="muted center">Results are heading to your group chat.</p>
      {resultsUrl && (
        <a class="button primary" href={resultsUrl}>
          See the season leaderboard
        </a>
      )}
    </section>
  );
}
