import { afterEach, describe, expect, it, vi } from "vitest";
import * as navigation from "./navigation";

const actions = () => ({
  openRoom: vi.fn(),
  openSpace: vi.fn(),
  openSettings: vi.fn(),
  startChat: vi.fn(),
  newRoom: vi.fn(),
  explore: vi.fn(),
});

describe("navigation", () => {
  afterEach(() => navigation.resetNavigation());

  it("does nothing while nothing is configured", () => {
    expect(() => {
      navigation.openRoom("!a:hs.org");
      navigation.openSpace("!s:hs.org");
      navigation.openSettings();
      navigation.startChat();
      navigation.newRoom();
      navigation.explore();
    }).not.toThrow();
  });

  it("calls what was configured, with its arguments", () => {
    const a = actions();
    navigation.configureNavigation(a);
    navigation.openRoom("!a:hs.org");
    navigation.openSpace("!s:hs.org");
    navigation.openSettings("notifications");
    navigation.openSettings();
    navigation.startChat();
    navigation.newRoom();
    navigation.explore();
    expect(a.openRoom).toHaveBeenCalledWith("!a:hs.org");
    expect(a.openSpace).toHaveBeenCalledWith("!s:hs.org");
    expect(a.openSettings.mock.calls).toEqual([["notifications"], [undefined]]);
    expect(a.startChat).toHaveBeenCalledOnce();
    expect(a.newRoom).toHaveBeenCalledOnce();
    expect(a.explore).toHaveBeenCalledOnce();
  });

  it("forgets what was configured when reset", () => {
    const a = actions();
    navigation.configureNavigation(a);
    navigation.resetNavigation();
    navigation.openRoom("!a:hs.org");
    navigation.explore();
    expect(a.openRoom).not.toHaveBeenCalled();
    expect(a.explore).not.toHaveBeenCalled();
  });

  it("uses the latest configuration", () => {
    const first = actions();
    const second = actions();
    navigation.configureNavigation(first);
    navigation.configureNavigation(second);
    navigation.newRoom();
    expect(first.newRoom).not.toHaveBeenCalled();
    expect(second.newRoom).toHaveBeenCalledOnce();
  });

  it("keeps a newer configuration when an older owner resets late", () => {
    // Adding an account mounts the new Chat before the old one's reset (a microtask) runs.
    const old = actions();
    const next = actions();
    navigation.configureNavigation(old);
    navigation.configureNavigation(next);
    navigation.resetNavigation(old);
    navigation.newRoom();
    expect(next.newRoom).toHaveBeenCalledOnce();
    navigation.resetNavigation(next);
    navigation.newRoom();
    expect(next.newRoom).toHaveBeenCalledOnce();
  });
});
