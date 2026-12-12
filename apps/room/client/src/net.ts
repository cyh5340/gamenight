import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { io, type Socket } from "socket.io-client";
import type { Ack, ClientToServer, ServerToClient, StatePayload } from "@gamenight/shared";
import { randomToken, store } from "./storage";

type GameSocket = Socket<ServerToClient, ClientToServer>;

export type Status = "connecting" | "online" | "offline";

export interface Connection {
  status: Status;
  state: StatePayload | null;
  /** Seated in the game. False until the player picks a name. */
  joined: boolean;
  needsName: boolean;
  kicked: string | null;
  fatal: string | null;
  /** Milliseconds to add to Date.now() to get server time. */
  clockOffset: number;
  join(name: string): Promise<Ack>;
  send(action: { type: string } & Record<string, unknown>): Promise<Ack>;
}

// Each room gets its own seat token, keyed by host (one room server per origin).
const scope = location.host;

function roomKey(): string {
  const fromUrl = new URLSearchParams(location.search).get("k");
  if (fromUrl) store.set(`gn:k:${scope}`, fromUrl);
  return fromUrl ?? store.get(`gn:k:${scope}`) ?? "";
}

function seatToken(): string {
  let token = store.get(`gn:token:${scope}`);
  if (!token) {
    token = randomToken();
    store.set(`gn:token:${scope}`, token);
  }
  return token;
}

export function useConnection(): Connection {
  const [status, setStatus] = useState<Status>("connecting");
  const [state, setState] = useState<StatePayload | null>(null);
  const [joined, setJoined] = useState(false);
  const [needsName, setNeedsName] = useState(false);
  const [kicked, setKicked] = useState<string | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [clockOffset, setClockOffset] = useState(0);
  const socketRef = useRef<GameSocket | null>(null);
  const token = useMemo(seatToken, []);

  useEffect(() => {
    const socket: GameSocket = io({
      auth: { k: roomKey() },
      transports: ["polling", "websocket"],
      reconnectionDelay: 500,
      reconnectionDelayMax: 4000,
    });
    socketRef.current = socket;

    // Every (re)connect re-identifies with the same token: same seat, full state.
    socket.on("connect", () => {
      setStatus("online");
      socket.emit("hello", { token }, (res) => {
        if (res.ok) {
          setJoined(true);
          setNeedsName(false);
        } else if (res.error === "needs-name") {
          setJoined(false);
          setNeedsName(true);
        } else if (res.error !== "removed") {
          setFatal(res.error ?? "Couldn't join.");
        }
      });
    });
    socket.on("disconnect", () => setStatus("offline"));
    socket.on("connect_error", (e) => {
      setStatus("offline");
      if (e.message === "bad-room-key") {
        setFatal("This link is missing its room key. Open it again from the group chat.");
        socket.disconnect();
      }
    });
    socket.on("state", (p) => {
      setClockOffset(p.serverNow - Date.now());
      setState(p);
    });
    socket.on("kicked", (p) => {
      setKicked(p.message);
      setJoined(false);
    });

    // iOS freezes background tabs; when the player flips back from iMessage, reconnect now
    // instead of waiting for the backoff timer.
    const onVisible = () => {
      if (document.visibilityState === "visible" && !socket.connected && !socket.active) socket.connect();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onVisible);
      socket.close();
    };
  }, [token]);

  const emitAck = <T,>(fn: (cb: (res: T) => void) => void, fallback: T): Promise<T> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(fallback), 8000);
      fn((res) => {
        clearTimeout(timer);
        resolve(res);
      });
    });

  return {
    status,
    state,
    joined,
    needsName,
    kicked,
    fatal,
    clockOffset,
    async join(name) {
      const socket = socketRef.current;
      if (!socket) return { ok: false, error: "Not connected yet." };
      store.set("gn:name", name);
      const res = await emitAck<Ack>(
        (cb) => socket.emit("hello", { token, name }, cb),
        { ok: false, error: "No answer from the room. Check your connection." },
      );
      if (res.ok) {
        setJoined(true);
        setNeedsName(false);
      }
      return res;
    },
    send(action) {
      const socket = socketRef.current;
      if (!socket?.connected) return Promise.resolve({ ok: false, error: "Reconnecting…" });
      return emitAck<Ack>((cb) => socket.emit("action", action, cb), {
        ok: false,
        error: "No answer from the room. Try again.",
      });
    },
  };
}

/** Seconds left until `deadline` (server time), re-rendering every 250ms. */
export function useCountdown(deadline: number | null, clockOffset: number): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === null) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [deadline]);
  if (deadline === null) return null;
  return Math.max(0, Math.ceil((deadline - (now + clockOffset)) / 1000));
}
