import { afterEach, describe, expect, it } from "vitest";
import { noteOpened, recentRooms, resetRecentRooms } from "./recentRooms";

afterEach(resetRecentRooms);

describe("recently opened rooms", () => {
  it("lists the latest first, the room on screen left out", () => {
    noteOpened("!a");
    noteOpened("!b");
    noteOpened("!c");
    expect(recentRooms("!c")).toEqual(["!b", "!a"]);
    expect(recentRooms(null)).toEqual(["!c", "!b", "!a"]);
  });

  it("moves a room opened again to the front, once", () => {
    noteOpened("!a");
    noteOpened("!b");
    noteOpened("!a");
    expect(recentRooms(null)).toEqual(["!a", "!b"]);
  });

  it("keeps the latest 20", () => {
    for (let i = 0; i < 25; i++) noteOpened(`!r${i}`);
    const kept = recentRooms(null);
    expect(kept).toHaveLength(20);
    expect(kept[0]).toBe("!r24");
    expect(kept[kept.length - 1]).toBe("!r5");
  });

  it("is forgotten when switching account", () => {
    noteOpened("!a");
    resetRecentRooms();
    expect(recentRooms(null)).toEqual([]);
  });
});
