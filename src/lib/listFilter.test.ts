import { flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { listFilter, resetListFilter, setListFilter } from "./listFilter";
import { roomSummary } from "../test/fixtures";

describe("listFilter", () => {
  it("holds nothing at first, then the function itself, then nothing again", () => {
    expect(listFilter()).toBeNull();
    const dms = (r: { is_dm: boolean }) => r.is_dm;
    setListFilter(dms);
    flush();
    // The function is stored, not called as an update.
    expect(listFilter()).toBe(dms);
    expect(listFilter()?.(roomSummary({ is_dm: true }))).toBe(true);
    resetListFilter();
    flush();
    expect(listFilter()).toBeNull();
  });
});
