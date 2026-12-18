import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import Toasts from "./Toasts";
import { resetToasts, showError, showToast } from "./lib/toast";
import { $, $$, mount } from "./test/mount";

afterEach(() => resetToasts());

const texts = (host: HTMLElement) => $$(host, ".toast-text").map((el) => el.textContent);

describe("toasts", () => {
  it("go away by themselves, an error later than the rest", () => {
    vi.useFakeTimers();
    const host = mount(() => <Toasts />);
    showToast("Link copied");
    showError("Could not change the tag", new Error("offline"));
    flush();
    expect(texts(host)).toEqual(["Link copied", "Could not change the tag: offline"]);
    expect($(host, "[role=alert]")!.textContent).toContain("offline");
    vi.advanceTimersByTime(5_000);
    flush();
    expect(texts(host)).toEqual(["Could not change the tag: offline"]);
    vi.advanceTimersByTime(6_000);
    flush();
    expect(texts(host)).toEqual([]);
  });

  it("can be dismissed", () => {
    const host = mount(() => <Toasts />);
    showError("No", "reason");
    flush();
    $(host, "[aria-label=Dismiss]")!.click();
    flush();
    expect(texts(host)).toEqual([]);
  });

  it("show the same text once, and only the last few", () => {
    const host = mount(() => <Toasts />);
    for (const text of ["a", "b", "a", "c", "d"]) showToast(text);
    flush();
    expect(texts(host)).toEqual(["a", "c", "d"]);
  });
});
