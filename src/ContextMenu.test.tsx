import { afterEach, describe, expect, it, vi } from "vitest";
import ContextMenu, { closeContextMenu, InlineMenu, openContextMenuAt, type MenuItem } from "./ContextMenu";
import Toasts from "./Toasts";
import { resetToasts } from "./lib/toast";
import { deferred } from "./test/backend";
import { $, $$, byText, click, mount, settle } from "./test/mount";

afterEach(async () => {
  closeContextMenu();
  resetToasts();
  await settle();
});

async function show(items: MenuItem[]) {
  const host = mount(() => (
    <>
      <ContextMenu />
      <Toasts />
    </>
  ));
  openContextMenuAt(0, 0, items);
  await settle();
  return host;
}

const entry = (label: string) =>
  byText(document.body, label, ".context-menu-label")?.closest<HTMLButtonElement>("button");

describe("menu entries", () => {
  it("show ticks, hints and counts, and only run when enabled", async () => {
    const onClick = vi.fn();
    await show([
      { heading: "Room" },
      { label: "On", checked: true, onClick },
      { label: "Off", checked: false, onClick },
      { label: "Not now", disabled: true, hint: "Already in", onClick },
      "separator",
      { label: "Plain", hint: "Ctrl+K", badge: 120, onClick },
    ]);
    expect(entry("On")!.getAttribute("role")).toBe("menuitemcheckbox");
    expect(entry("On")!.getAttribute("aria-checked")).toBe("true");
    expect(entry("Off")!.getAttribute("aria-checked")).toBe("false");
    expect(entry("Plain")!.getAttribute("role")).toBe("menuitem");
    expect(entry("Plain")!.hasAttribute("aria-checked")).toBe(false);
    expect($(entry("Plain")!, ".context-menu-hint")!.textContent).toBe("Ctrl+K");
    expect($(entry("Plain")!, ".count-badge")!.textContent).toBe("99+");
    await click(entry("Not now"));
    expect(onClick).not.toHaveBeenCalled();
    await click(entry("On"));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect($(document.body, ".context-menu")).toBeNull();
  });

  it("does not open for a list with nothing to choose", async () => {
    await show([{ heading: "Empty" }, "separator"]);
    expect($(document.body, ".context-menu")).toBeNull();
  });

  it("says when an action fails, whether it throws or rejects", async () => {
    const host = await show([{ label: "Copy", failed: "Could not copy", onClick: () => Promise.reject("denied") }]);
    await click(entry("Copy"));
    openContextMenuAt(0, 0, [
      {
        label: "Break",
        onClick: () => {
          throw new Error("oops");
        },
      },
    ]);
    await settle();
    await click(entry("Break"));
    expect($$(host, ".toast-text").map((t) => t.textContent)).toEqual([
      "Could not copy: denied",
      "“Break” did not work: oops",
    ]);
  });
});

describe("a menu above a point", () => {
  it("keeps its bottom edge at y, also when its size changes later", async () => {
    let height = 200;
    const sizes = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
    const resizes: (() => void)[] = [];
    const Observer = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        resizes.push(() => callback([], this));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    try {
      mount(() => <ContextMenu />);
      openContextMenuAt(20, 500, [{ label: "Sign out", onClick: () => {} }], { above: true });
      await settle();
      const menu = $(document.body, ".context-menu")!;
      expect(menu.style.top).toBe("300px");
      expect(menu.style.left).toBe("20px");
      height = 120;
      resizes.forEach((callback) => callback());
      expect(menu.style.top).toBe("380px");
      // Without it, y is the top edge.
      closeContextMenu();
      openContextMenuAt(20, 500, [{ label: "Sign out", onClick: () => {} }]);
      await settle();
      expect($(document.body, ".context-menu")!.style.top).toBe("500px");
    } finally {
      sizes.mockRestore();
      globalThis.ResizeObserver = Observer;
    }
  });
});

describe("submenus", () => {
  it("nest, and load only when opened", async () => {
    const d = deferred<MenuItem[]>();
    const load = vi.fn(() => d.promise);
    const onClick = vi.fn();
    await show([{ label: "Add to space", items: [{ label: "Garden", load }] }]);
    expect(load).not.toHaveBeenCalled();
    await click(entry("Add to space"));
    await click(entry("Garden"));
    expect(load).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("Loading…");
    d.resolve([{ label: "Herbs", onClick }]);
    await settle();
    expect(document.body.textContent).not.toContain("Loading…");
    await click(entry("Herbs"));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect($(document.body, ".context-menu")).toBeNull();
  });
});

describe("a menu inside a page", () => {
  it("runs its entries in place, reports failures, and opens submenus as a menu", async () => {
    const onClick = vi.fn();
    const host = mount(() => (
      <>
        <ContextMenu />
        <Toasts />
        <InlineMenu
          items={[
            { label: "Fail", onClick: () => Promise.reject("no") },
            { label: "Role", load: async () => [{ label: "Admin", onClick }] },
          ]}
        />
      </>
    ));
    await click(entry("Fail"));
    expect($(host, ".toast-text")!.textContent).toBe("“Fail” did not work: no");
    expect($(host, ".context-menu.inline")).not.toBeNull();
    await click(entry("Role"));
    await click(entry("Admin"));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
