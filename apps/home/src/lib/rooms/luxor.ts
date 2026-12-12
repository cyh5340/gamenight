// LuxorRoomProvider: one sandbox per game, restored from a prebuilt room snapshot.
// Implemented in M1 (see scripts/build-room-snapshot.ts). Until then, ROOM_PROVIDER=local.

import type { CreateRoomInput, RoomHandle, RoomProvider } from "./provider";

export class LuxorRoomProvider implements RoomProvider {
  readonly name = "luxor" as const;

  async create(_input: CreateRoomInput): Promise<RoomHandle> {
    throw new Error("LuxorRoomProvider lands in M1. Set ROOM_PROVIDER=local for now.");
  }

  async destroy(_ref: string): Promise<void> {
    throw new Error("LuxorRoomProvider lands in M1.");
  }

  async list(): Promise<{ ref: string; roomId: string | null }[]> {
    return [];
  }
}
