// A chat's credits page (linked from /credits). Anyone in the chat can open it; the token is
// unguessable and maps to one chat. Payments land here in the next step.

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { config } from "@/lib/config";
import { formatCredits, recentCreditEvents } from "@/lib/credits";
import { db, type GroupRow } from "@/lib/db";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Game Night credits", robots: { index: false } };

const LABELS: Record<string, string> = {
  grant: "Starter credit",
  topup: "Top-up",
  vm_running: "Game time",
  vm_paused: "Saved games (asleep)",
  build: "Brand-new game",
  retheme: "New game",
  adjust: "Adjustment",
};

export default async function CreditsPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const chat = db().prepare("SELECT * FROM groups WHERE pay_token = ?").get(token) as GroupRow | undefined;
  if (!chat) notFound();
  const events = recentCreditEvents(chat.id, 15);
  const p = config.pricing;
  return (
    <main>
      <p className="eyebrow">Game Night · this chat</p>
      <h1>{formatCredits(chat.credits)} of credit</h1>
      <p className="muted">
        {chat.vm_state === "paused"
          ? "Your games are asleep and wake up when you open a game link."
          : chat.vm_state === "running"
            ? "Your games are awake."
            : "No games saved right now."}
        {chat.credits <= 0 && chat.out_of_credit_at
          ? ` Out of credit: saved games are kept for ${p.graceDays} days after running out.`
          : ""}
      </p>

      <div className="card" style={{ marginTop: 16 }}>
        <p style={{ fontWeight: 650 }}>Add credit</p>
        <p className="muted">Anyone in the chat can top up for everyone. Payments are coming soon.</p>
      </div>

      <h2>How credit is used</h2>
      <div className="card">
        <table>
          <tbody>
            <tr><td>New game for your chat</td><td className="num">{p.rethemeCents}¢</td></tr>
            <tr><td>Brand-new game built from scratch</td><td className="num">{p.freshBuildCents}¢</td></tr>
            <tr><td>Playing (while anyone is in a game)</td><td className="num">{p.runningPerHourCents}¢ / hour</td></tr>
            <tr><td>Keeping your games saved while asleep</td><td className="num">{p.pausedPerDayCents}¢ / day</td></tr>
          </tbody>
        </table>
      </div>

      {events.length > 0 && (
        <>
          <h2>Recent activity</h2>
          <div className="card">
            <table>
              <tbody>
                {events.map((e, i) => (
                  <tr key={i}>
                    <td>
                      {LABELS[e.kind] ?? e.kind}
                      {e.detail ? <span className="muted"> · {e.detail}</span> : null}
                      <br />
                      <span className="muted" style={{ fontSize: ".8rem" }}>{new Date(e.at).toLocaleString("en-US", { timeZone: config.defaultTimeZone })}</span>
                    </td>
                    <td className="num">{e.amount > 0 ? "+" : ""}{formatCredits(e.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </main>
  );
}
