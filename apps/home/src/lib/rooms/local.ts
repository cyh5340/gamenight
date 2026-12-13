// Runs each room as a local child process (the same server that runs in a Luxor sandbox).
// Used for development and phone testing on a LAN.

import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { config } from "../config";
import type { CreateRoomInput, RoomHandle, RoomProvider } from "./provider";

const ROOM_DIR = resolve(process.cwd(), "../room");

export function lanAddress(): string {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === "IPv4" && !a.internal) return a.address;
    }
  }
  return "localhost";
}

function freePort(start: number): Promise<number> {
  return new Promise((ok, fail) => {
    const srv = createServer();
    srv.once("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE" && start < 9000) freePort(start + 1).then(ok, fail);
      else fail(e);
    });
    srv.listen(start, "0.0.0.0", () => srv.close(() => ok(start)));
  });
}

export class LocalRoomProvider implements RoomProvider {
  readonly name = "local" as const;
  private readonly children = new Map<string, { pid: number; roomId: string }>();

  async create(input: CreateRoomInput): Promise<RoomHandle> {
    const port = await freePort(8100);
    const host = process.env.ROOM_PUBLIC_HOST || lanAddress();
    const child = spawn("pnpm", ["exec", "tsx", "server/index.ts"], {
      cwd: ROOM_DIR,
      env: {
        ...process.env,
        PORT: String(port),
        ROOM_ID: input.roomId,
        ROOM_KEY: input.roomKey,
        ROOM_SECRET: input.roomSecret,
        GAME_KIND: input.kind,
        THEME: input.theme ?? "",
        HOME_URL: config.internalUrl,
        RESULTS_URL: input.resultsUrl,
        NODE_ENV: "development",
      },
      stdio: ["ignore", "inherit", "inherit"],
      detached: true,
    });
    child.unref();
    if (!child.pid) throw new Error("Failed to start local room process");
    this.children.set(String(child.pid), { pid: child.pid, roomId: input.roomId });
    await waitForHealth(`http://127.0.0.1:${port}/healthz`, 20_000);
    return { ref: String(child.pid), url: `http://${host}:${port}` };
  }

  async destroy(ref: string): Promise<void> {
    const pid = Number(ref);
    this.children.delete(ref);
    try {
      process.kill(-pid, "SIGTERM"); // whole process group (pnpm -> tsx -> node)
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }

  async list() {
    return [...this.children.entries()].map(([ref, c]) => ({ ref, roomId: c.roomId }));
  }
}

export async function waitForHealth(url: string, timeoutMs: number): Promise<void> {
  const until = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < until) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch (e) {
      lastError = e;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Room did not become healthy at ${url}: ${String(lastError)}`);
}
