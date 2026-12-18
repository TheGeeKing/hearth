import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offerText, resetPrefill, takeText } from "./prefill";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(resetPrefill);

describe("text handed to the next window", () => {
  it("goes to a window of its kind, once", () => {
    offerText("explore", "rust");
    expect(takeText("explore")).toBe("rust");
    expect(takeText("explore")).toBe("");
  });

  it("is left alone by a window of another kind", () => {
    offerText("explore", "rust");
    expect(takeText("people")).toBe("");
    expect(takeText("explore")).toBe("rust");
  });

  it("is gone after 2 seconds", () => {
    offerText("people", "ana");
    vi.advanceTimersByTime(2000);
    expect(takeText("people")).toBe("");
  });

  it("is still there just before", () => {
    offerText("people", "ana");
    vi.advanceTimersByTime(1999);
    expect(takeText("people")).toBe("ana");
  });
});
