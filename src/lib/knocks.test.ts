import { describe, expect, it, vi } from "vitest";
import { fire } from "../test/backend";
import { listenKnocks, watchKnocks } from "./knocks";

describe("requests to join, as told by the backend", () => {
  it("reaches every watcher with the room", async () => {
    const stop = await listenKnocks();
    const a = vi.fn();
    const b = vi.fn();
    const offA = watchKnocks(a);
    const offB = watchKnocks(b);
    fire("knocks-changed", "!r:hs.org");
    expect(a).toHaveBeenCalledWith("!r:hs.org");
    expect(b).toHaveBeenCalledWith("!r:hs.org");
    offA();
    offB();
    stop();
  });

  it("stops calling a watcher that was removed", async () => {
    const stop = await listenKnocks();
    const a = vi.fn();
    watchKnocks(a)();
    fire("knocks-changed", "!r:hs.org");
    expect(a).not.toHaveBeenCalled();
    stop();
  });

  it("still calls the others when a watcher removes the next one during delivery", async () => {
    const stop = await listenKnocks();
    const calls: string[] = [];
    let offSecond = () => {};
    const off = watchKnocks(() => {
      calls.push("first");
      offSecond();
    });
    offSecond = watchKnocks(() => calls.push("second"));
    const third = watchKnocks(() => calls.push("third"));
    fire("knocks-changed", "!r:hs.org");
    expect(calls).toEqual(["first", "second", "third"]);
    off();
    third();
    stop();
  });
});
