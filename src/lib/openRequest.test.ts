import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backend, callsTo, deferred, fire } from "../test/backend";
import type { OpenHost } from "./openRequest";

const nav = () => ({
  openRoom: vi.fn(),
  openSpace: vi.fn(),
  openSettings: vi.fn(),
  startChat: vi.fn(),
  newRoom: vi.fn(),
  explore: vi.fn(),
});
const request = (over: Record<string, unknown> = {}) => ({
  account_id: "a1",
  room_id: "!r:x",
  event_id: "$e",
  ...over,
});
const accounts = (...ids: string[]) => ids.map((account_id) => ({ account_id, user_id: `@${account_id}:x`, active: false }));

/** Fresh modules, so no click, jump or waiting state leaks from a test to the next. */
async function load() {
  vi.resetModules();
  const [open, navigation, jump, toast] = await Promise.all([
    import("./openRequest"),
    import("./navigation"),
    import("./jump"),
    import("./toast"),
  ]);
  return { open, navigation, jump, toast };
}
const flushAll = async () => {
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0);
};

let stop: (() => void) | undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(() => stop?.());

function start(m: Awaited<ReturnType<typeof load>>, host: Partial<OpenHost> = {}) {
  const switchTo = host.switchTo ?? vi.fn(async () => true);
  stop = m.open.startOpenRequests({ activeAccount: () => "a1", ...host, switchTo });
  return switchTo;
}

describe("a click on a notification", () => {
  it("opens the room and jumps to the message, once the chat is there", async () => {
    const m = await load();
    backend({ take_open_request: request(), room_reachable: true });
    start(m);
    await flushAll();
    // Nothing yet: no chat is configured (start-up, or signing in).
    const actions = nav();
    m.navigation.configureNavigation(actions);
    await flushAll();
    expect(actions.openRoom).toHaveBeenCalledExactlyOnceWith("!r:x");
    expect(m.jump.takeJump("!r:x")).toBe("$e");
  });

  it("an invitation opens without a jump", async () => {
    const m = await load();
    backend({ take_open_request: request({ event_id: null }), room_reachable: true });
    const actions = nav();
    m.navigation.configureNavigation(actions);
    start(m);
    await flushAll();
    expect(actions.openRoom).toHaveBeenCalledWith("!r:x");
    expect(m.jump.takeJump("!r:x")).toBeNull();
  });

  it("does nothing when there is no click", async () => {
    const m = await load();
    backend({ take_open_request: null });
    const actions = nav();
    m.navigation.configureNavigation(actions);
    start(m);
    await flushAll();
    expect(actions.openRoom).not.toHaveBeenCalled();
  });

  it("takes a click that comes while the app runs", async () => {
    const m = await load();
    let next: unknown = null;
    backend({ take_open_request: () => next, room_reachable: true });
    const actions = nav();
    m.navigation.configureNavigation(actions);
    start(m);
    await flushAll();
    next = request({ room_id: "!late:x" });
    fire("open-request", null);
    await flushAll();
    expect(actions.openRoom).toHaveBeenCalledExactlyOnceWith("!late:x");
  });

  it("for another account: switches first, then opens in the new chat", async () => {
    const m = await load();
    backend({ take_open_request: request({ account_id: "a2" }), list_accounts: accounts("a1", "a2"), room_reachable: true });
    const first = nav();
    const second = nav();
    m.navigation.configureNavigation(first);
    const switchTo = vi.fn(async () => {
      // As App does: the old chat goes, a new one comes.
      m.navigation.resetNavigation();
      m.navigation.configureNavigation(second);
      return true;
    });
    start(m, { switchTo });
    await flushAll();
    expect(switchTo).toHaveBeenCalledExactlyOnceWith("a2");
    expect(first.openRoom).not.toHaveBeenCalled();
    expect(second.openRoom).toHaveBeenCalledExactlyOnceWith("!r:x");
  });

  it("waits for the new chat after the switch", async () => {
    const m = await load();
    backend({ take_open_request: request({ account_id: "a2" }), list_accounts: accounts("a1", "a2"), room_reachable: true });
    const first = nav();
    m.navigation.configureNavigation(first);
    start(m, {
      switchTo: async () => {
        m.navigation.resetNavigation();
        return true;
      },
    });
    await flushAll();
    expect(first.openRoom).not.toHaveBeenCalled();
    const second = nav();
    m.navigation.configureNavigation(second);
    await flushAll();
    expect(second.openRoom).toHaveBeenCalledWith("!r:x");
  });

  it("for an account that is not signed in any more: dropped quietly", async () => {
    const m = await load();
    backend({ take_open_request: request({ account_id: "gone" }), list_accounts: accounts("a1", "a2"), room_reachable: true });
    const actions = nav();
    m.navigation.configureNavigation(actions);
    const switchTo = start(m);
    await flushAll();
    expect(switchTo).not.toHaveBeenCalled();
    expect(actions.openRoom).not.toHaveBeenCalled();
    expect(m.toast.toasts()).toEqual([]);
  });

  it("gives up when the switch fails", async () => {
    const m = await load();
    backend({ take_open_request: request({ account_id: "a2" }), list_accounts: accounts("a1", "a2"), room_reachable: true });
    const actions = nav();
    m.navigation.configureNavigation(actions);
    start(m, { switchTo: async () => false });
    await flushAll();
    expect(actions.openRoom).not.toHaveBeenCalled();
  });

  it("waits for the room list when the room has not arrived yet", async () => {
    const m = await load();
    let arrived = false;
    backend({ take_open_request: request(), room_reachable: () => arrived });
    const actions = nav();
    m.navigation.configureNavigation(actions);
    start(m);
    await flushAll();
    expect(actions.openRoom).not.toHaveBeenCalled();
    arrived = true;
    fire("room-list", []);
    await flushAll();
    expect(actions.openRoom).toHaveBeenCalledExactlyOnceWith("!r:x");
    expect(m.toast.toasts()).toEqual([]);
  });

  it("says so when the room never arrives, after ten seconds", async () => {
    const m = await load();
    backend({ take_open_request: request(), room_reachable: false });
    const actions = nav();
    m.navigation.configureNavigation(actions);
    start(m);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(m.toast.toasts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(m.toast.toasts().map((t) => t.text)).toEqual(["Could not open the conversation"]);
    expect(actions.openRoom).not.toHaveBeenCalled();
    expect(m.jump.takeJump("!r:x")).toBeNull();
  });

  it("a click that waited too long for a chat is dropped", async () => {
    const m = await load();
    backend({ take_open_request: request(), room_reachable: true });
    start(m);
    await flushAll();
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    const actions = nav();
    m.navigation.configureNavigation(actions);
    await flushAll();
    expect(actions.openRoom).not.toHaveBeenCalled();
  });

  it("two clicks in a row: the last one wins", async () => {
    const m = await load();
    const slow = deferred<boolean>();
    backend({
      take_open_request: request({ room_id: "!first:x" }),
      room_reachable: ({ roomId }: Record<string, unknown>) => (roomId === "!first:x" ? slow.promise : true),
    });
    const actions = nav();
    m.navigation.configureNavigation(actions);
    start(m);
    await flushAll();
    backend({ take_open_request: request({ room_id: "!second:x", event_id: "$2" }) });
    fire("open-request", null);
    await flushAll();
    slow.resolve(true);
    await flushAll();
    expect(actions.openRoom.mock.calls).toEqual([["!second:x"]]);
    expect(m.jump.takeJump("!first:x")).toBeNull();
    expect(m.jump.takeJump("!second:x")).toBe("$2");
    expect(callsTo("take_open_request")).toHaveLength(2);
  });

  it("stops listening when asked", async () => {
    const m = await load();
    backend({ take_open_request: null });
    start(m);
    await flushAll();
    stop?.();
    stop = undefined;
    const before = callsTo("take_open_request").length;
    fire("open-request", null);
    await flushAll();
    expect(callsTo("take_open_request")).toHaveLength(before);
  });
});
