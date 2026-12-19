// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeOnBack, openLayers, STAY, whenNoLayers } from "./backClose";

// The module stops its own popstate events, so wait for them to have passed.
const popped = () => new Promise((done) => setTimeout(done, 30));
const back = async () => {
  history.back();
  await popped();
};

describe("closeOnBack", () => {
  beforeEach(() => vi.stubGlobal("matchMedia", () => ({ matches: true })));
  afterEach(() => vi.unstubAllGlobals());

  it("keeps a layer that must stay, and what is under it", async () => {
    const under = vi.fn();
    let stays = true;
    closeOnBack(under);
    closeOnBack(() => (stays ? STAY : undefined));
    await back();
    await back();
    expect(under).not.toHaveBeenCalled();
    expect(openLayers()).toBe(2);
    stays = false;
    await back();
    await back();
    expect(under).toHaveBeenCalledOnce();
  });

  it("keeps the room entry when a room opens as a layer closes", async () => {
    history.replaceState({}, "");
    const release = closeOnBack(() => {});
    release();
    history.pushState({ room: true }, "");
    await popped();
    expect(history.state?.room).toBe(true);
  });

  it("waits for the layers over it, including one that opens as another closes", async () => {
    const done = vi.fn();
    const menu = closeOnBack(() => {});
    whenNoLayers(done);
    // The menu's action opens a dialog as the menu closes.
    menu();
    const dialog = closeOnBack(() => {});
    await popped();
    expect(done).not.toHaveBeenCalled();
    dialog();
    await popped();
    expect(done).toHaveBeenCalledOnce();
  });
});
