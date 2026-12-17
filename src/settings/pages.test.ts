import { describe, expect, it } from "vitest";
import { revealSetting } from "./pages";

describe("revealing a setting", () => {
  it("skips the sample messages of a preview", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<div inert><button>Seen by Sam</button></div><label class="settings-field"><span>Seen by</span><select></select></label>';
    document.body.append(root);
    expect(revealSetting(root, "Seen by")).toBe(true);
    expect(document.activeElement).toBe(root.querySelector("select"));
    root.remove();
  });
});
