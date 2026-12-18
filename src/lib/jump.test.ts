import { flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { jumpsAsked, requestJump, resetJump, takeJump } from "./jump";

afterEach(resetJump);

describe("jumping to a message", () => {
  it("is taken once", () => {
    requestJump("!a:hs.org", "$e");
    expect(takeJump("!a:hs.org")).toBe("$e");
    expect(takeJump("!a:hs.org")).toBeNull();
  });

  it("is for the right room only", () => {
    requestJump("!a:hs.org", "$e");
    expect(takeJump("!b:hs.org")).toBeNull();
    expect(takeJump("!a:hs.org")).toBe("$e");
  });

  it("is replaced by a later one", () => {
    requestJump("!a:hs.org", "$old");
    requestJump("!b:hs.org", "$new");
    expect(takeJump("!a:hs.org")).toBeNull();
    expect(takeJump("!b:hs.org")).toBe("$new");
  });

  it("is forgotten when switching account", () => {
    requestJump("!a:hs.org", "$e");
    resetJump();
    expect(takeJump("!a:hs.org")).toBeNull();
  });

  it("counts the requests", () => {
    const before = jumpsAsked();
    requestJump("!a:hs.org", "$e");
    flush();
    expect(jumpsAsked()).toBe(before + 1);
  });
});
