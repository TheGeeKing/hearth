import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import html from "../../index.html?raw";
import early from "../../public/theme.js?raw";

/** A system that is light or dark, and can change its mind. */
function system(light: boolean) {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  const query = {
    matches: light,
    addEventListener: (_: string, f: never) => listeners.add(f),
    removeEventListener: (_: string, f: never) => listeners.delete(f),
  };
  vi.stubGlobal("matchMedia", () => query);
  return (now: boolean) => {
    query.matches = now;
    listeners.forEach((f) => f({ matches: now }));
    flush();
  };
}
const marks = () => ({ ...document.documentElement.dataset });

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of Object.keys(document.documentElement.dataset)) delete document.documentElement.dataset[key];
});

describe("appearance", () => {
  const cases = [null, "{damaged", "null", "{}", ...["system", "light", "dark"].map((theme) => JSON.stringify({ theme })),
    JSON.stringify({ theme: "light", textSize: "larger", compact: true })];
  for (const stored of cases) {
    for (const light of [true, false]) {
      it(`starts as it goes on: ${stored}, on a ${light ? "light" : "dark"} system`, async () => {
        system(light);
        if (stored) localStorage.setItem("prefs", stored);
        new Function(early)();
        const before = marks();
        vi.resetModules();
        const { followAppearance } = await import("./appearance");
        const stop = followAppearance();
        flush();
        expect(marks()).toEqual(before);
        stop();
      });
    }
  }

  it("a chosen theme beats the system, also when that changes", async () => {
    const change = system(false);
    vi.resetModules();
    const { followAppearance, theme } = await import("./appearance");
    const { setPref } = await import("./prefs");
    const stop = followAppearance();
    flush();
    expect(theme()).toBe("dark");
    change(true);
    expect(marks().theme).toBe("light");
    setPref("theme", "dark");
    expect(marks().theme).toBe("dark");
    change(false);
    change(true);
    expect(theme()).toBe("dark");
    stop();
  });

  it("needs no inline script, which the security policy would block", () => {
    expect([...html.matchAll(/<script(?![^>]*\ssrc=)/g)]).toHaveLength(0);
    // In the head and not deferred: it has run before anything is painted.
    expect(html.indexOf('<script src="/theme.js"></script>')).toBeGreaterThan(0);
    expect(html.indexOf("/theme.js")).toBeLessThan(html.indexOf("<body>"));
  });
});
