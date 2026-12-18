import { flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { backend, callsTo, deferred } from "../test/backend";
import type { RoomSummary } from "./api";
import * as mute from "./mute";

async function fresh() {
  mute.resetMutes();
  return mute;
}

afterEach(() => mute.resetMutes());

const room = (room_id: string, extra: Partial<RoomSummary> = {}) =>
  ({ room_id, name: room_id, is_space: false, children: [], ...extra }) as RoomSummary;

describe("room mutes", () => {
  it("loads from the backend; a mute whose end has passed does not count", async () => {
    const t = Date.now();
    backend({ get_muted_rooms: { "!a:x": t + 60_000, "!b:x": t - 1_000 } });
    const m = await fresh();
    m.loadMutes();
    await new Promise((r) => setTimeout(r, 0));
    expect(m.isMutedNow("!a:x")).toBe(true);
    expect(m.muteEnd("!a:x")).toBe(t + 60_000);
    expect(m.isMutedNow("!b:x")).toBe(false);
    expect(m.muteEnd("!b:x")).toBeUndefined();
  });

  it("mutes at once, before the backend answers", async () => {
    const d = deferred<Record<string, number>>();
    backend({ set_room_mute: () => d.promise });
    const m = await fresh();
    m.muteRoom("!a:x", null);
    flush();
    expect(m.isMutedNow("!a:x")).toBe(true);
    expect(m.muteEnd("!a:x")).toBe(m.MUTE_FOREVER);
    expect(callsTo("set_room_mute")).toEqual([{ roomId: "!a:x", until: m.MUTE_FOREVER }]);
    d.resolve({ "!a:x": m.MUTE_FOREVER, "!z:x": m.MUTE_FOREVER });
    await new Promise((r) => setTimeout(r, 0));
    expect(m.isMutedNow("!z:x")).toBe(true);
  });

  it("unmutes at once and tells the backend", async () => {
    backend({ set_room_mute: {} });
    const m = await fresh();
    m.muteRoom("!a:x", 60_000);
    flush();
    m.unmuteRoom("!a:x");
    flush();
    expect(m.isMutedNow("!a:x")).toBe(false);
    expect(callsTo("set_room_mute").slice(-1)[0]).toEqual({ roomId: "!a:x", until: null });
  });

  it("goes back to what it was when the backend refuses, and says so", async () => {
    const m = await fresh();
    backend({ set_room_mute: () => Promise.reject("disk full"), set_user_muted: () => Promise.reject("disk full") });
    await expect(m.muteRoom("!a:x", null)).rejects.toBe("disk full");
    await expect(m.muteUser("@a:x", true)).rejects.toBe("disk full");
    flush();
    expect(m.isMutedNow("!a:x")).toBe(false);
    expect(m.isUserMuted("@a:x")).toBe(false);
  });

  it("a muted space mutes its rooms and sub-spaces, but not unrelated ones", async () => {
    backend({ set_room_mute: {} });
    const m = await fresh();
    const rooms = [
      room("!space", { is_space: true, children: ["!sub", "!r1"] }),
      room("!sub", { is_space: true, children: ["!r2"] }),
      room("!r1"),
      room("!r2"),
      room("!other"),
    ];
    m.muteRoom("!space", null);
    flush();
    expect(m.mutedRoomIds(rooms)).toEqual(new Set(["!space", "!sub", "!r1", "!r2"]));
  });

  it("copes with a space that contains itself", async () => {
    backend({ set_room_mute: {} });
    const m = await fresh();
    m.muteRoom("!s", null);
    flush();
    expect(m.mutedRoomIds([room("!s", { is_space: true, children: ["!s"] })])).toEqual(new Set(["!s"]));
  });

  it("resetMutes forgets everything", async () => {
    backend({ set_room_mute: {} });
    const m = await fresh();
    m.muteRoom("!a:x", null);
    flush();
    m.resetMutes();
    flush();
    expect(m.isMutedNow("!a:x")).toBe(false);
  });
});

describe("user mutes", () => {
  it("mutes optimistically and takes the backend's list as the truth", async () => {
    backend({ set_user_muted: () => ["@a:x", "@b:x"] });
    const m = await fresh();
    m.muteUser("@a:x", true);
    flush();
    expect(m.isUserMuted("@a:x")).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(m.isUserMuted("@b:x")).toBe(true);
  });

  it("unmutes one person only", async () => {
    backend({ set_user_muted: () => ["@a:x"] });
    const m = await fresh();
    m.muteUser("@a:x", true);
    flush();
    m.muteUser("@b:x", true);
    flush();
    m.muteUser("@b:x", false);
    flush();
    expect(m.isUserMuted("@a:x")).toBe(true);
    expect(m.isUserMuted("@b:x")).toBe(false);
  });
});

describe("describeMute", () => {
  it("says forever for the far future", async () => {
    const m = await fresh();
    expect(m.describeMute(m.MUTE_FOREVER)).toBe("until you unmute it");
  });
  it("shows only a time for today and adds the weekday for later", async () => {
    const m = await fresh();
    const soon = new Date();
    soon.setHours(23, 59, 0, 0);
    if (soon.getTime() <= Date.now()) soon.setTime(Date.now() + 60_000);
    const today = new Date().toDateString() === soon.toDateString();
    const text = m.describeMute(soon.getTime());
    expect(text.startsWith("until ")).toBe(true);
    if (today) expect(text).not.toMatch(/Mon|Tue|Wed|Thu|Fri|Sat|Sun/);
    const later = m.describeMute(Date.now() + 3 * 86_400_000);
    expect(later).toMatch(/^until \w{3,}/);
    expect(later.length).toBeGreaterThan("until 1:00 PM".length - 1);
  });
});
