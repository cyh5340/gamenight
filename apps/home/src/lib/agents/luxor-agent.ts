// Luxor agent: takes the Linq agent's game spec, builds the game inside a Luxor sandbox with
// OpenAI's Codex CLI (`codex exec`, preinstalled on Luxor's base image), checks it, starts it,
// exposes its port, and returns the public URL.
//
// Two builders behind one interface:
//  - LuxorGameBuilder (GAME_BUILDER=luxor): the real thing.
//  - LocalGameBuilder (default for local dev): no Luxor, no cost; serves the built-in
//    Who Said It? room so the fake chat and phone testing still work end to end.

import { config } from "../config";
import { LocalRoomProvider } from "../rooms/local";
import { ACCEPTANCE_SCRIPT, BUILD_CONTRACT, GAME_DIR, GAME_PORT, KIT_DIR } from "./contract";
import type { GameSpec } from "./linq-agent";

export interface BuildContext {
  roomId: string;
  roomKey: string;
  roomSecret: string;
  resultsUrl: string;
  /** Called as soon as the sandbox exists, so a /stop mid-build can tear it down. */
  onStarted?: (ref: string, provider: "luxor" | "local") => void;
}

export interface BuiltGame {
  /** Provider reference used to tear the game down later (Luxor session id, local pid). */
  ref: string;
  /** Public URL players open (preview URL from exposePort, or a LAN URL locally). */
  url: string;
  provider: "luxor" | "local";
  /** OpenAI tokens Codex reported across the build (and repair) runs. */
  buildTokens?: number;
}

export type Progress = (stage: "building" | "testing" | "deploying", detail?: string) => void;

export interface GameBuilder {
  build(spec: GameSpec, ctx: BuildContext, onProgress: Progress): Promise<BuiltGame>;
  destroy(ref: string): Promise<void>;
}

export async function gameBuilder(): Promise<GameBuilder> {
  const g = globalThis as typeof globalThis & { __gamenightBuilder?: GameBuilder };
  g.__gamenightBuilder ??= process.env.GAME_BUILDER === "luxor" ? new LuxorGameBuilder() : new LocalGameBuilder();
  return g.__gamenightBuilder;
}

// ---- local (dev) ---------------------------------------------------------------------

class LocalGameBuilder implements GameBuilder {
  private readonly rooms = new LocalRoomProvider();

  async build(spec: GameSpec, ctx: BuildContext, onProgress: Progress): Promise<BuiltGame> {
    onProgress("building", "local dev builder: using the built-in game");
    const handle = await this.rooms.create({
      roomId: ctx.roomId,
      kind: "who-said-it",
      theme: spec.theme,
      roomSecret: ctx.roomSecret,
      roomKey: ctx.roomKey,
      resultsUrl: ctx.resultsUrl,
    });
    ctx.onStarted?.(handle.ref, "local");
    return { ...handle, provider: "local" };
  }

  destroy(ref: string): Promise<void> {
    return this.rooms.destroy(ref);
  }
}

// ---- Luxor -------------------------------------------------------------------------------

// Codex has no spend cap flag; the wall-clock timeout is the cost backstop.
const BUILD_TIMEOUT_MS = Number(process.env.BUILD_TIMEOUT_MS || 12 * 60_000);
/** Empty = Codex's default model. */
const BUILD_MODEL = process.env.BUILD_MODEL ?? "";

function sh(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

class LuxorGameBuilder implements GameBuilder {
  async build(spec: GameSpec, ctx: BuildContext, onProgress: Progress): Promise<BuiltGame> {
    const { LuxorSandbox, stdoutText, stderrText } = await import("@luxorai/sandbox");
    const snapshotId = process.env.ROOM_SNAPSHOT_ID;
    if (!snapshotId) throw new Error("ROOM_SNAPSHOT_ID is not set (run scripts/build-builder-snapshot.ts)");

    const sandbox = new LuxorSandbox(); // LUXOR_API_KEY from env
    // Max duration is the cost backstop: the sandbox pauses itself even if we never clean up.
    const session = await sandbox.createAndWait({
      name: `gamenight-${ctx.roomId}`,
      snapshotId,
      maxDurationMs: config.roomMaxDurationMs,
      // Small on purpose: Codex mostly waits on the API, and the game is one light Node process.
      cpuCores: config.gameCpu,
      memoryMb: config.gameMemoryMb,
      tags: ["gamenight", "room"],
      metadata: { roomId: ctx.roomId },
      // Transparent injection: the VM only ever sees the placeholder secrets://OPENAI_API_KEY;
      // Luxor swaps in the real key on matching requests to api.openai.com, outside the VM.
      secretPolicies: [process.env.LUXOR_SECRET_POLICY || "openai"],
    });
    ctx.onStarted?.(session.id, "luxor");

    try {
      const run = async (script: string, opts: { timeoutMs?: number; env?: Record<string, string> } = {}) => {
        const res = await session.exec("bash", { args: ["-lc", script], timeoutMs: opts.timeoutMs ?? 120_000, env: opts.env, maxOutputBytes: 200_000 });
        return { ok: res.exitCode === 0, out: `${stdoutText(res)}\n${stderrText(res)}`.trim() };
      };

      // Fresh working copy of the starter (deps already installed in the snapshot).
      await session.writeFile(`${KIT_DIR}/CONTRACT.md`, BUILD_CONTRACT);
      // Codex reads AGENTS.md from the working directory automatically.
      await session.writeFile(`${KIT_DIR}/AGENTS.md`, BUILD_CONTRACT);
      const prep = await run(`rm -rf ${GAME_DIR} && cp -r ${KIT_DIR} ${GAME_DIR}`);
      if (!prep.ok) throw new Error(`prep failed: ${prep.out.slice(-500)}`);
      await session.writeFile(
        `${GAME_DIR}/BUILD_PROMPT.md`,
        `# Build this game: ${spec.title}\n\nStyle: ${spec.style.toUpperCase()} (see the ${spec.style.toUpperCase()} notes in CONTRACT.md)\nPlanned players: ${spec.playerCount}${spec.playerCount === 1 ? " (SOLO: no waiting for others; see item 8 in CONTRACT.md)" : ""}\n\n${spec.buildPrompt}\n\nTheme: ${spec.theme ?? "(none)"}\nTarget length: about ${spec.estMinutes} minutes.\n\nFollow CONTRACT.md exactly. Done = \`npm run selftest\` passes.\n`,
      );

      // The VM is the sandbox, so Codex's own sandbox/approvals are bypassed (as its docs intend
      // for externally sandboxed environments).
      // `codex exec` reads CODEX_API_KEY (OPENAI_API_KEY alone sends no auth header).
      const codexEnv = { CODEX_API_KEY: "secrets://OPENAI_API_KEY", OPENAI_API_KEY: "secrets://OPENAI_API_KEY" };
      let buildTokens = 0;
      const codex = async (prompt: string) => {
        const res = await run(
          // Full transcript goes to a log; we read its tail (errors + the final "tokens used").
          `cd ${GAME_DIR} && codex exec --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox -C ${GAME_DIR}${BUILD_MODEL ? ` -m ${sh(BUILD_MODEL)}` : ""} ${sh(prompt)} < /dev/null > /home/tenki/codex-$(date +%s).log 2>&1; ec=$?; tail -c 20000 $(ls -t /home/tenki/codex-*.log | head -1); exit $ec`,
          { timeoutMs: BUILD_TIMEOUT_MS, env: codexEnv },
        );
        // codex exec prints "tokens used" followed by the count.
        const m = /tokens used\s*\n?\s*([\d,]+)/i.exec(res.out);
        if (m) buildTokens += Number(m[1]!.replace(/,/g, ""));
        return res;
      };

      onProgress("building");
      const built = await codex("Read AGENTS.md (the build contract) and BUILD_PROMPT.md, then build the game. Run `npm run selftest` and fix problems until it passes.");
      if (!built.ok) throw new Error(`build agent failed: ${built.out.slice(-800)}`);

      onProgress("testing");
      // Two gates: the agent's own selftest (plays a full game), then the platform's acceptance
      // check, written fresh here so the agent can't weaken it (3 players must all see each other,
      // wrong room key refused). One repair pass if either fails; otherwise no link is posted.
      const verify = async () => {
        const selftest = await run(`cd ${GAME_DIR} && RESULTS_FILE=${GAME_DIR}/selftest-results.json timeout 180 npm run selftest`, { timeoutMs: 200_000 });
        if (!selftest.ok) return { ok: false, what: "`npm run selftest`", out: selftest.out };
        await session.writeFile(`${KIT_DIR}/acceptance.mjs`, ACCEPTANCE_SCRIPT);
        const acceptance = await run(`cd ${KIT_DIR} && node acceptance.mjs ${GAME_DIR}`, { timeoutMs: 60_000 });
        if (!acceptance.ok) return { ok: false, what: "the platform's multiplayer presence check (see 'Presence protocol' in AGENTS.md)", out: acceptance.out };
        return { ok: true, what: "", out: acceptance.out };
      };
      let check = await verify();
      if (!check.ok) {
        onProgress("testing", `repairing: ${check.what} failed`);
        await codex(`The game in this directory was built for BUILD_PROMPT.md under AGENTS.md, but ${check.what} failed when the platform ran it. Fix the game so it passes, then run \`npm run selftest\` again. Output tail:\n${check.out.slice(-3000)}`);
        check = await verify();
        if (!check.ok) throw new Error(`${check.what} failed: ${check.out.slice(-800)}`);
      }

      onProgress("deploying");
      // Game process gets the room secrets; the build agent never did.
      const env = {
        PORT: String(GAME_PORT),
        ROOM_ID: ctx.roomId,
        ROOM_KEY: ctx.roomKey,
        ROOM_SECRET: ctx.roomSecret,
        HOME_URL: config.internalUrl,
        RESULTS_URL: ctx.resultsUrl,
        NODE_ENV: "production",
      };
      const exports = Object.entries(env).map(([k, v]) => `${k}=${sh(v)}`).join(" ");
      const start = await run(
        `cd ${GAME_DIR} && (env ${exports} setsid nohup npm start > ${GAME_DIR}/server.log 2>&1 &) && for i in $(seq 1 40); do curl -sf localhost:${GAME_PORT}/healthz && exit 0; sleep 0.5; done; tail -50 ${GAME_DIR}/server.log; exit 1`,
        { timeoutMs: 60_000 },
      );
      if (!start.ok) throw new Error(`game failed to start: ${start.out.slice(-800)}`);

      const exposed = await session.exposePort(GAME_PORT, { ttlMs: config.roomMaxDurationMs });
      // Hostnames include a region; always use what the API returns.
      const url = exposed.previewUrl.replace(/\/$/, "");
      await waitForPublicHealth(`${url}/healthz`);
      return { ref: session.id, url, provider: "luxor", buildTokens };
    } catch (e) {
      await session.close().catch(() => {});
      throw e;
    }
  }

  async destroy(ref: string): Promise<void> {
    const { LuxorSandbox, SessionNotFoundError } = await import("@luxorai/sandbox");
    try {
      const session = await new LuxorSandbox().get(ref);
      // Terminating deletes the session's preview URLs too (sessions docs).
      await session.close();
    } catch (e) {
      if (e instanceof SessionNotFoundError) return;
      throw e;
    }
  }
}

async function waitForPublicHealth(url: string): Promise<void> {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (res.ok) return;
    } catch {
      /* not routable yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`preview URL never became healthy: ${url}`);
}
