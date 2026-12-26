import { describe, expect, it, vi } from "vitest";
import { clearLastRooms, loadLastRooms, saveLastRooms } from "./lastRooms";

describe("the last room of each space", () => {
  it("comes back after a save", () => {
    saveLastRooms("@a:hs.org", new Map([["!space:hs.org", "!room:hs.org"]]));
    expect(loadLastRooms("@a:hs.org").get("!space:hs.org")).toBe("!room:hs.org");
  });

  it("is kept apart for each account", () => {
    saveLastRooms("@a:hs.org", new Map([["!s:hs.org", "!one:hs.org"]]));
    saveLastRooms("@b:hs.org", new Map([["!s:hs.org", "!two:hs.org"]]));
    expect(loadLastRooms("@a:hs.org").get("!s:hs.org")).toBe("!one:hs.org");
    expect(loadLastRooms("@b:hs.org").get("!s:hs.org")).toBe("!two:hs.org");
    expect(loadLastRooms("@c:hs.org").size).toBe(0);
  });

  it("is deleted for the account that is signed out only", () => {
    saveLastRooms("@a:hs.org", new Map([["!s:hs.org", "!one:hs.org"]]));
    saveLastRooms("@b:hs.org", new Map([["!s:hs.org", "!two:hs.org"]]));
    clearLastRooms("@a:hs.org");
    expect(localStorage.getItem("last-rooms:@a:hs.org")).toBeNull();
    expect(loadLastRooms("@b:hs.org").size).toBe(1);
  });

  it("starts empty when what was stored is corrupt", () => {
    localStorage.setItem("last-rooms:@a:hs.org", "{not json");
    expect(loadLastRooms("@a:hs.org").size).toBe(0);
  });

  it("does not throw when the storage is full", () => {
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    try {
      expect(() => saveLastRooms("@a:hs.org", new Map([["!s:hs.org", "!r:hs.org"]]))).not.toThrow();
    } finally {
      set.mockRestore();
    }
  });
});
