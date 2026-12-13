// Stable public link posted in the group chat. Never points straight at a room: room URLs die
// with the room. While a game is live this page forwards players to the room; afterwards it
// shows the results and the season leaderboard.
//
// The forward happens in JS (not a 302) so link-preview fetchers, which don't run JS, always
// see this page's Open Graph tags and render a nice card in iMessage.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { GameSummary } from "@gamenight/shared";
import { config } from "@/lib/config";
import { db } from "@/lib/db";
import { formatEta } from "@/lib/eta";
import { buildEta, displayTitle, getGameBySlug, getGroup, leaderboard, stillPlayable } from "@/lib/games";
import { formatWhen } from "@/lib/when";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

function summaryOf(json: string | null): GameSummary | null {
  try {
    return json ? (JSON.parse(json) as GameSummary) : null;
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const game = getGameBySlug(slug);
  if (!game) return { title: "Game Night 🎄" };
  const title = `🎄 Game Night: ${displayTitle(game)}`;
  const summary = summaryOf(game.summary_json);
  const winner = summary?.awards.find((a) => a.key === "winner")?.name;
  const description =
    game.status === "finished"
      ? winner
        ? `${winner} won! See the results and the season leaderboard.`
        : "See the results and the season leaderboard."
      : game.status === "scheduled" && game.scheduled_for
        ? `Game night ${formatWhen(game.scheduled_for, config.defaultTimeZone)}. Play on your phone, nothing to install.`
        : "Tap to join. Play on your phone, nothing to install.";
  return {
    title,
    description,
    openGraph: { title, description, type: "website", siteName: "Game Night" },
    twitter: { card: "summary_large_image", title, description },
    robots: { index: false },
  };
}

export default async function GamePage({ params }: Props) {
  const { slug } = await params;
  const game = getGameBySlug(slug);
  if (!game) notFound();
  const title = displayTitle(game);
  const summary = summaryOf(game.summary_json);
  const board = leaderboard(game.group_id, getGroup(game.group_id)?.season);

  if (game.status === "live" && game.room_url) {
    return (
      <main style={{ textAlign: "center" }}>
        <div className="hero">🎄</div>
        <h1>{title}</h1>
        <p className="muted">Taking you to the game…</p>
        <p style={{ marginTop: 24 }}>
          <a className="button" href={`/g/${slug}/go`}>
            Join the game
          </a>
        </p>
        <script dangerouslySetInnerHTML={{ __html: `location.replace(${JSON.stringify(`/g/${slug}/go`)})` }} />
      </main>
    );
  }

  if (game.status === "designing" || game.status === "building") {
    const left = Math.max(30_000, (game.build_started_at ?? Date.now()) + buildEta() - Date.now());
    return (
      <main style={{ textAlign: "center" }}>
        <meta httpEquiv="refresh" content="5" />
        <div className="hero">🧑‍🍳</div>
        <h1>{game.status === "designing" ? "Inventing your game…" : `Building ${title}…`}</h1>
        <p className="muted">Ready in {formatEta(left)}. This page turns into the game as soon as it's ready.</p>
      </main>
    );
  }

  if (game.status === "scheduled") {
    const rsvps = (db().prepare("SELECT COUNT(*) AS n FROM rsvps WHERE game_id = ?").get(game.id) as { n: number }).n;
    return (
      <main style={{ textAlign: "center" }}>
        <meta httpEquiv="refresh" content="30" />
        <div className="hero">⏳</div>
        <h1>Game night {formatWhen(game.scheduled_for ?? Date.now(), config.defaultTimeZone)}</h1>
        <p className="muted">
          {rsvps > 0 ? `${rsvps} in so far. ` : ""}Keep this page open; it turns into the game link when it's time.
        </p>
        <Leaderboard rows={board} />
      </main>
    );
  }

  return (
    <main>
      <p className="eyebrow">{title}</p>
      {summary && summary.roundsPlayed > 0 ? (
        <Results summary={summary} />
      ) : (
        <>
          <div className="hero">🎄</div>
          <h1>{game.status === "finished" ? "Game over" : "This game has ended"}</h1>
          <p className="muted">Start a new one with /play in your group chat.</p>
        </>
      )}
      {stillPlayable(game) && (
        <p style={{ marginTop: 20 }}>
          <a className="button" href={`/g/${slug}/go`}>
            Back to the game
          </a>
        </p>
      )}
      <Leaderboard rows={board} />
      <p className="muted" style={{ marginTop: 28, fontSize: ".85rem" }}>
        Game Night never stores your messages, only the names you type into games.
      </p>
    </main>
  );
}

function Results({ summary }: { summary: GameSummary }) {
  const winner = summary.awards.find((a) => a.key === "winner");
  return (
    <>
      <h1>🏆 {winner ? `${winner.name} wins!` : "Results"}</h1>
      {summary.theme && <p className="muted">Theme: {summary.theme}</p>}
      <div className="card" style={{ marginTop: 16 }}>
        <table>
          <tbody>
            {summary.standings.map((s) => (
              <tr key={s.playerId}>
                <td>
                  {s.rank}. {s.name}
                </td>
                <td className="num">{s.score}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {summary.bestLine && (
        <>
          <h2>😂 Funniest line</h2>
          <p className="quote">“{summary.bestLine.text}”</p>
          <p className="muted">by {summary.bestLine.author}</p>
        </>
      )}
      {summary.awards.filter((a) => a.key !== "winner").length > 0 && (
        <>
          <h2>Awards</h2>
          <div className="card">
            <table>
              <tbody>
                {summary.awards
                  .filter((a) => a.key !== "winner")
                  .map((a) => (
                    <tr key={a.key}>
                      <td>{a.label}</td>
                      <td className="num">
                        <strong>{a.name}</strong> <span className="muted">{a.detail}</span>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

function Leaderboard({ rows }: { rows: ReturnType<typeof leaderboard> }) {
  if (rows.length === 0) return null;
  return (
    <>
      <h2 style={{ textAlign: "left" }}>Season leaderboard</h2>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Player</th>
              <th className="num">Wins</th>
              <th className="num">Pts</th>
              <th className="num">Games</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name}>
                <td>{r.name}</td>
                <td className="num">{r.wins}</td>
                <td className="num">{r.points}</td>
                <td className="num">{r.games}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
