import { describe, expect, it } from "vitest";
import { moveTo } from "./reorder";

describe("moveTo", () => {
  const ids = ["a", "b", "c", "d"];
  it("moves an item down: the index is taken before removing it", () => {
    expect(moveTo(ids, "a", 3)).toEqual(["b", "c", "a", "d"]);
    expect(moveTo(ids, "a", 4)).toEqual(["b", "c", "d", "a"]);
  });
  it("moves an item up", () => {
    expect(moveTo(ids, "d", 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveTo(ids, "c", 1)).toEqual(["a", "c", "b", "d"]);
  });
  it("leaves the list alone for an unknown item and does not change the input", () => {
    expect(moveTo(ids, "z", 0)).toEqual(ids);
    moveTo(ids, "a", 4);
    expect(ids).toEqual(["a", "b", "c", "d"]);
  });
});
