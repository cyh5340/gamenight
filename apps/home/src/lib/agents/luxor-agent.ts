// Luxor agent: takes the Linq agent's plan and puts a game online in a Luxor sandbox, then
// returns the public URL. Two ways:
//  - build: OpenAI's Codex CLI (`codex exec`, preinstalled on Luxor's base image) writes a new
//    game; it's checked, started, exposed, and its code is saved to the library.
//  - deployTemplate: a saved game is restored with a new game.config.json (re-themed for this
//    person), re-checked, started and exposed. No AI runs in the VM.
//
// Two builders behind one interface:
//  - LuxorGameBuilder (GAME_BUILDER=luxor): the real thing.
//  - LocalGameBuilder (default for local dev): no Luxor, no cost; serves the built-in
//    Who Said It? room so the fake chat and phone testing still work end to end.

import { config } from "../config";
import { LocalRoomProvider } from "../rooms/local";
import { getOrCreateChatVm, stopGameInVm } from "../chat-vm";
import { ACCEPTANCE_SCRIPT, BUILD_CONTRACT, GAME_DIR, GAME_PORT, KIT_DIR } from "./contract";
import type { GameSpec } from "./linq-agent";

export interface BuildContext {
  roomId: string;
  roomKey: string;
  roomSecret: string;
  resultsUrl: string;
  /** Build/run inside this chat's VM. Omitted for one-off VMs (library seeding). */
  chatId?: string;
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
  /** Fresh builds only: the verified code (tar.gz, no node_modules) and its config, for the library. */
  archive?: Uint8Array;
  defaultConfig?: string;
}

export type Progress = (stage: "building" | "testing" | "deploying", detail?: string) => void;

export interface GameBuilder {
  build(spec: GameSpec, ctx: BuildContext, onProgress: Progress): Promise<BuiltGame>;
  /** Re-theme a saved game with a new config (no AI build). Only the Luxor builder supports it. */
  deployTemplate?(archive: Uint8Array, configJson: string, ctx: BuildContext, onProgress: Progress): Promise<BuiltGame>;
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

type Session = Awaited<ReturnType<InstanceType<typeof import("@luxorai/sandbox").LuxorSandbox>["createAndWait"]>>;
type Run = (script: string, opts?: { timeoutMs?: number; env?: Record<string, string> }) => Promise<{ ok: boolean; out: string }>;

class LuxorGameBuilder implements GameBuilder {
  /**
   * Where the game runs: the chat's own VM (current game stopped first; URL already exposed),
   * or for chat-less work (library seeding) a one-off VM that's closed afterwards.
   */
  private async open(ctx: BuildContext, withCodex: boolean): Promise<{ session: Session; run: Run; url: string | null; oneOff: boolean }> {
    const { LuxorSandbox, stdoutText, stderrText } = await import("@luxorai/sandbox");
    const runner = (session: Session): Run => async (script, opts = {}) => {
      const res = await session.exec("bash", { args: ["-lc", script], timeoutMs: opts.timeoutMs ?? 120_000, env: opts.env, maxOutputBytes: 200_000 });
      return { ok: res.exitCode === 0, out: `${stdoutText(res)}\n${stderrText(res)}`.trim() };
    };
    if (ctx.chatId) {
      const { session, url } = await getOrCreateChatVm(ctx.chatId);
      ctx.onStarted?.(session.id, "luxor");
      await stopGameInVm(session);
      return { session, run: runner(session), url, oneOff: false };
    }
    const snapshotId = process.env.ROOM_SNAPSHOT_ID;
    if (!snapshotId) throw new Error("ROOM_SNAPSHOT_ID is not set (run scripts/build-builder-snapshot.ts)");
    const session = await new LuxorSandbox().createAndWait({
      name: `gamenight-${ctx.roomId}`,
      snapshotId,
      // Max duration is the cost backstop: the sandbox pauses itself even if we never clean up.
      maxDurationMs: config.roomMaxDurationMs,
      // Small on purpose: Codex mostly waits on the API, and the game is one light Node process.
      cpuCores: config.gameCpu,
      memoryMb: config.gameMemoryMb,
      tags: ["gamenight", "room"],
      metadata: { roomId: ctx.roomId },
      // Transparent injection: the VM only ever sees the placeholder secrets://OPENAI_API_KEY;
      // Luxor swaps in the real key on matching requests to api.openai.com, outside the VM.
      // Re-themed templates run no AI in the VM, so they don't get the policy at all.
      ...(withCodex ? { secretPolicies: [process.env.LUXOR_SECRET_POLICY || "openai"] } : {}),
    });
    ctx.onStarted?.(session.id, "luxor");
    return { session, run: runner(session), url: null, oneOff: true };
  }

  /**
   * Two gates: the game's own selftest (plays a full game), then the platform's acceptance
   * check, written fresh here so the build agent can't weaken it.
   */
  private async verify(session: Session, run: Run) {
    const selftest = await run(`cd ${GAME_DIR} && RESULTS_FILE=${GAME_DIR}/selftest-results.json timeout 180 npm run selftest`, { timeoutMs: 200_000 });
    if (!selftest.ok) return { ok: false, what: "`npm run selftest`", out: selftest.out };
    await session.writeFile(`${KIT_DIR}/acceptance.mjs`, ACCEPTANCE_SCRIPT);
    const acceptance = await run(`cd ${KIT_DIR} && node acceptance.mjs ${GAME_DIR}`, { timeoutMs: 60_000 });
    if (!acceptance.ok) return { ok: false, what: "the platform's acceptance check (see 'Presence protocol' and 'Customization' in AGENTS.md)", out: acceptance.out };
    return { ok: true, what: "", out: acceptance.out };
  }

  /** Start the game with its room secrets (never given to the build agent) and expose its port. */
  private async startAndExpose(session: Session, run: Run, ctx: BuildContext, exposedUrl: string | null): Promise<string> {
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
    // A chat VM's port is exposed once; one-off VMs expose it now. Hostnames include a region,
    // so always use what the API returns.
    const url = exposedUrl ?? (await session.exposePort(GAME_PORT, { ttlMs: config.roomMaxDurationMs })).previewUrl.replace(/\/$/, "");
    await waitForPublicHealth(`${url}/healthz`);
    return url;
  }

  async build(spec: GameSpec, ctx: BuildContext, onProgress: Progress): Promise<BuiltGame> {
    const { session, run, url: exposedUrl, oneOff } = await this.open(ctx, true);
    try {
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
      let check = await this.verify(session, run);
      if (!check.ok) {
        onProgress("testing", `repairing: ${check.what} failed`);
        await codex(`The game in this directory was built for BUILD_PROMPT.md under AGENTS.md, but ${check.what} failed when the platform ran it. Fix the game so it passes, then run \`npm run selftest\` again. Output tail:\n${check.out.slice(-3000)}`);
        check = await this.verify(session, run);
        if (!check.ok) throw new Error(`${check.what} failed: ${check.out.slice(-800)}`);
      }

      // Save the verified code (without dependencies or run-time files) for the library.
      const packed = await run(
        `cd ${GAME_DIR} && tar --exclude=node_modules --exclude='*.log' --exclude=state.json --exclude=selftest-results.json --exclude=AGENTS.md --exclude=CONTRACT.md -czf /home/tenki/template.tgz .`,
      );
      const archive = packed.ok ? await session.readFile("/home/tenki/template.tgz") : undefined;
      const defaultConfig = packed.ok ? new TextDecoder().decode(await session.readFile(`${GAME_DIR}/game.config.json`)) : undefined;

      onProgress("deploying");
      const url = await this.startAndExpose(session, run, ctx, exposedUrl);
      return { ref: session.id, url, provider: "luxor", buildTokens, archive, defaultConfig };
    } catch (e) {
      // Never delete a chat's VM over a failed game; its other saved state stays.
      if (oneOff) await session.close().catch(() => {});
      throw e;
    }
  }

  /** Re-theme a saved game: restore its code, drop in a new config, re-check, start. No AI runs. */
  async deployTemplate(archive: Uint8Array, configJson: string, ctx: BuildContext, onProgress: Progress): Promise<BuiltGame> {
    const { session, run, url: exposedUrl, oneOff } = await this.open(ctx, false);
    try {
      onProgress("building", "re-theming a saved game");
      await session.writeFile("/home/tenki/template.tgz", archive);
      const prep = await run(
        `rm -rf ${GAME_DIR} && mkdir -p ${GAME_DIR} && tar -xzf /home/tenki/template.tgz -C ${GAME_DIR} && cp -r ${KIT_DIR}/node_modules ${GAME_DIR}/`,
      );
      if (!prep.ok) throw new Error(`template restore failed: ${prep.out.slice(-500)}`);
      await session.writeFile(`${GAME_DIR}/game.config.json`, configJson);

      onProgress("testing");
      const check = await this.verify(session, run);
      if (!check.ok) throw new Error(`re-themed game failed ${check.what}: ${check.out.slice(-800)}`);

      onProgress("deploying");
      const url = await this.startAndExpose(session, run, ctx, exposedUrl);
      return { ref: session.id, url, provider: "luxor" };
    } catch (e) {
      // Never delete a chat's VM over a failed game; its other saved state stays.
      if (oneOff) await session.close().catch(() => {});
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
