// Presence polling is built on effects with cleanups and timers: exactly the
// reactive plumbing a framework upgrade can break quietly.
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { backend, callsTo } from "../test/backend";
import { mount, unmountAll } from "../test/mount";
import * as presence from "./presence";

const online = { state: "online", last_active_ago: 0, status: null };

async function fresh() {
  vi.useFakeTimers();
  presence.resetPresence();
  return presence;
}
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

afterEach(() => {
  unmountAll();
  presence.resetPresence();
  vi.useRealTimers();
});

describe("watchPresence", () => {
  it("asks about the people on screen soon after they appear, and exposes the answer", async () => {
    backend({ user_presence: () => ({ "@a:x": online }) });
    const p = await fresh();
    mount(() => {
      p.watchPresence(() => ["@a:x", "@a:x"]);
      return <div />;
    });
    expect(callsTo("user_presence")).toEqual([]);
    await advance(400);
    expect(callsTo("user_presence")).toEqual([{ userIds: ["@a:x"] }]);
    expect(p.presenceOf("@a:x")?.state).toBe("online");
    expect(p.presenceOf("@nobody:x")).toBeUndefined();
    expect(p.presenceOf(null)).toBeUndefined();
  });

  it("follows the list: a person who leaves the screen is no longer asked about", async () => {
    backend({ user_presence: () => ({}) });
    const p = await fresh();
    const [ids, setIds] = createSignal(["@a:x", "@b:x"]);
    mount(() => {
      p.watchPresence(ids);
      return <div />;
    });
    await advance(400);
    expect(callsTo("user_presence")[0]).toEqual({ userIds: ["@a:x", "@b:x"] });

    setIds(["@b:x"]);
    await advance(0);
    await advance(61_000);
    const later = callsTo("user_presence").slice(1).flatMap((c) => c.userIds as string[]);
    expect(later).not.toContain("@a:x");
    expect(later).toContain("@b:x");
  });

  it("stops asking when the component is gone", async () => {
    backend({ user_presence: () => ({ "@a:x": online }) });
    const p = await fresh();
    mount(() => {
      p.watchPresence(() => ["@a:x"]);
      return <div />;
    });
    await advance(400);
    unmountAll();
    const before = callsTo("user_presence").length;
    await advance(5 * 60_000);
    expect(callsTo("user_presence").length).toBe(before);
  });

  it("two components showing the same person share one lookup, and one leaving keeps it", async () => {
    backend({ user_presence: () => ({ "@a:x": online }) });
    const p = await fresh();
    const [showSecond, setShowSecond] = createSignal(true);
    mount(() => {
      p.watchPresence(() => ["@a:x"]);
      return <div />;
    });
    mount(() => {
      p.watchPresence(() => (showSecond() ? ["@a:x"] : []));
      return <div />;
    });
    await advance(400);
    expect(callsTo("user_presence")).toEqual([{ userIds: ["@a:x"] }]);
    setShowSecond(false);
    await advance(0);
    await advance(61_000);
    expect(callsTo("user_presence").length).toBeGreaterThan(1);
  });

  it("gives up after two empty answers (servers with presence off)", async () => {
    backend({ user_presence: () => ({}) });
    const p = await fresh();
    mount(() => {
      p.watchPresence(() => ["@a:x"]);
      return <div />;
    });
    await advance(10 * 60_000);
    expect(callsTo("user_presence")).toHaveLength(2);
  });

  it("resetPresence forgets answers", async () => {
    backend({ user_presence: () => ({ "@a:x": online }) });
    const p = await fresh();
    mount(() => {
      p.watchPresence(() => ["@a:x"]);
      return <div />;
    });
    await advance(400);
    expect(p.presenceOf("@a:x")).toBeDefined();
    p.resetPresence();
    flush();
    expect(p.presenceOf("@a:x")).toBeUndefined();
  });
});

describe("describeAgo", () => {
  it("buckets by minutes, hours and days", async () => {
    const p = await fresh();
    expect(p.describeAgo(10_000)).toBe("just now");
    expect(p.describeAgo(5 * 60_000)).toBe("5 min ago");
    expect(p.describeAgo(3 * 3_600_000)).toBe("3 h ago");
    expect(p.describeAgo(72 * 3_600_000)).toBe("3 days ago");
  });
});
