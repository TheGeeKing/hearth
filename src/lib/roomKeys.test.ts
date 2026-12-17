import { describe, expect, it, vi } from "vitest";
import { roomKeys, takeRoomKeys, type RoomKeys } from "./roomKeys";

const keys = (): RoomKeys => ({ find: vi.fn(), markRead: vi.fn(() => true) });

describe("the keys of the open room", () => {
  it("belong to the room that took them, until it gives them back", () => {
    const a = keys();
    const give = takeRoomKeys(a);
    expect(roomKeys()).toBe(a);
    give();
    expect(roomKeys()).toBeNull();
  });

  it("stay with a newer room when an older one gives them back late", () => {
    const old = keys();
    const newer = keys();
    const giveOld = takeRoomKeys(old);
    const giveNewer = takeRoomKeys(newer);
    giveOld();
    expect(roomKeys()).toBe(newer);
    giveNewer();
    expect(roomKeys()).toBeNull();
  });
});
