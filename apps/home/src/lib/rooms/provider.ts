import type { GameKind } from "@gamenight/shared";
import { config } from "../config";

export interface CreateRoomInput {
  roomId: string;
  kind: GameKind;
  theme: string | null;
  /** Bearer secret the room uses to POST results back to home. */
  roomSecret: string;
  /** Join key players need (sent through the /g/:slug redirect, never posted in chat). */
  roomKey: string;
  /** Where the room's results screen links to (stable home URL). */
  resultsUrl: string;
}

export interface RoomHandle {
  /** Provider-specific reference used to destroy the room (pid, Luxor session id, ...). */
  ref: string;
  /** Public base URL players open (preview URL on Luxor, LAN URL locally). */
  url: string;
}

export interface RoomProvider {
  readonly name: "local" | "luxor";
  create(input: CreateRoomInput): Promise<RoomHandle>;
  /** Idempotent: destroying an already-gone room is not an error. */
  destroy(ref: string): Promise<void>;
  /** Rooms the provider knows about, for orphan cleanup. */
  list(): Promise<{ ref: string; roomId: string | null }[]>;
}

type GlobalWithProvider = typeof globalThis & { __gamenightRooms?: RoomProvider };

export async function roomProvider(): Promise<RoomProvider> {
  const g = globalThis as GlobalWithProvider;
  if (!g.__gamenightRooms) {
    if (config.roomProvider === "luxor") {
      const { LuxorRoomProvider } = await import("./luxor");
      g.__gamenightRooms = new LuxorRoomProvider();
    } else {
      const { LocalRoomProvider } = await import("./local");
      g.__gamenightRooms = new LocalRoomProvider();
    }
  }
  return g.__gamenightRooms;
}
