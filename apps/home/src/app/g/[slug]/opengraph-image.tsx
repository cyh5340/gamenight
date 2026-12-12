import { ImageResponse } from "next/og";
import { GAME_TITLES, type GameKind } from "@gamenight/shared";
import { getGameBySlug } from "@/lib/games";

export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "Game Night";

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const game = getGameBySlug(slug);
  const title = game ? (GAME_TITLES[game.kind as GameKind] ?? "Game Night") : "Game Night";
  const sub = game?.status === "finished" ? "Results are in" : "Tap to play on your phone";
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: "center",
          background: "linear-gradient(135deg, #0f3d2e 0%, #0d1512 60%, #5a0b17 100%)",
          color: "#fff",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ fontSize: 150 }}>🎄</div>
        <div style={{ fontSize: 40, letterSpacing: 6, textTransform: "uppercase", color: "#4fd1a1" }}>Game Night</div>
        <div style={{ fontSize: 92, fontWeight: 800, marginTop: 8 }}>{title}</div>
        <div style={{ fontSize: 40, marginTop: 18, color: "#f4c9cf" }}>{sub}</div>
      </div>
    ),
    size,
  );
}
