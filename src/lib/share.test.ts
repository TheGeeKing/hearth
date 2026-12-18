import { openUrl } from "@tauri-apps/plugin-opener";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openLink } from "./share";
import { resetToasts, toasts } from "./toast";

afterEach(() => resetToasts());

describe("openLink", () => {
  it("opens the link, and says nothing when that works", async () => {
    await openLink("https://example.org/a");
    flush();
    expect(openUrl).toHaveBeenCalledWith("https://example.org/a");
    expect(toasts()).toEqual([]);
  });

  it("says so when the system could not open it", async () => {
    vi.mocked(openUrl).mockRejectedValueOnce(new Error("no browser"));
    await openLink("https://example.org/b");
    flush();
    expect(toasts().map((t) => [t.kind, t.text])).toEqual([["error", "Could not open the link: no browser"]]);
  });
});
