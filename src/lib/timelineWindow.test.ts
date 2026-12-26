import { describe, expect, it } from "vitest";
import type { ListDiff } from "./listDiff";
import { shiftSpan } from "./timelineWindow";

const MAX = 100;
const shift = (span: { lo: number; hi: number }, len: number, diffs: ListDiff<unknown>[], follow = span.hi >= len) =>
  shiftSpan(span, len, diffs, MAX, follow);

describe("shiftSpan", () => {
  it("keeps following the newest message when the span reached the end", () => {
    expect(shift({ lo: 0, hi: 50 }, 50, [{ op: "pushBack", value: 1 }])).toEqual({ lo: 0, hi: 51 });
    expect(shift({ lo: 0, hi: 50 }, 50, [{ op: "append", values: [1, 2, 3] }])).toEqual({ lo: 0, hi: 53 });
  });

  it("drops the oldest rows off the top while following, past the row cap", () => {
    expect(shift({ lo: 0, hi: 100 }, 100, [{ op: "pushBack", value: 1 }])).toEqual({ lo: 1, hi: 101 });
  });

  it("does not follow new messages while reading history", () => {
    expect(shift({ lo: 10, hi: 60 }, 200, [{ op: "pushBack", value: 1 }])).toEqual({ lo: 10, hi: 60 });
  });

  it("shifts the span when items arrive before it", () => {
    expect(shift({ lo: 10, hi: 60 }, 200, [{ op: "pushFront", value: 1 }])).toEqual({ lo: 11, hi: 61 });
    expect(shift({ lo: 10, hi: 60 }, 200, [{ op: "insert", index: 3, value: 1 }])).toEqual({ lo: 11, hi: 61 });
  });

  it("widens the span when an item lands inside it", () => {
    expect(shift({ lo: 10, hi: 60 }, 200, [{ op: "insert", index: 30, value: 1 }])).toEqual({ lo: 10, hi: 61 });
  });

  it("ignores insertions after the span", () => {
    expect(shift({ lo: 10, hi: 60 }, 200, [{ op: "insert", index: 120, value: 1 }])).toEqual({ lo: 10, hi: 60 });
  });

  it("shifts back when items before the span are removed, and narrows for inside ones", () => {
    expect(shift({ lo: 10, hi: 60 }, 200, [{ op: "popFront" }])).toEqual({ lo: 9, hi: 59 });
    expect(shift({ lo: 10, hi: 60 }, 200, [{ op: "remove", index: 20 }])).toEqual({ lo: 10, hi: 59 });
  });

  it("clamps the end when the tail is cut", () => {
    expect(shift({ lo: 10, hi: 60 }, 200, [{ op: "truncate", length: 40 }])).toEqual({ lo: 10, hi: 40 });
  });

  it("starts over at the end after a reset or clear", () => {
    const values = Array.from({ length: 300 }, (_, i) => i);
    expect(shift({ lo: 10, hi: 60 }, 200, [{ op: "reset", values }])).toEqual({ lo: 200, hi: 300 });
    expect(shift({ lo: 10, hi: 60 }, 200, [{ op: "clear" }])).toEqual({ lo: 0, hi: 0 });
  });

  it("does not follow the end when it is rendered but far below the view", () => {
    expect(shift({ lo: 0, hi: 50 }, 50, [{ op: "pushBack", value: 1 }], false)).toEqual({ lo: 0, hi: 50 });
  });

  it("older history arriving at the top edge is left to be rendered later", () => {
    const page: ListDiff<unknown>[] = Array.from({ length: 40 }, () => ({ op: "pushFront", value: 1 }));
    expect(shift({ lo: 0, hi: 100 }, 100, page, false)).toEqual({ lo: 40, hi: 140 });
    expect(shift({ lo: 10, hi: 110 }, 300, [{ op: "insert", index: 10, value: 1 }])).toEqual({ lo: 11, hi: 111 });
  });

  it("the date divider moving to the front of an older page keeps the same messages", () => {
    const page: ListDiff<unknown>[] = Array.from({ length: 40 }, () => ({ op: "pushFront", value: 1 }));
    const diffs: ListDiff<unknown>[] = [{ op: "remove", index: 0 }, ...page, { op: "pushFront", value: 1 }];
    expect(shift({ lo: 0, hi: 100 }, 100, diffs, false)).toEqual({ lo: 41, hi: 140 });
  });

  it("an insert inside a full span widens it: the view drops the far rows", () => {
    expect(shift({ lo: 10, hi: 110 }, 300, [{ op: "insert", index: 50, value: 1 }])).toEqual({ lo: 10, hi: 111 });
  });

  it("starts at the end when nothing is rendered yet", () => {
    expect(shift({ lo: 0, hi: 0 }, 0, [{ op: "append", values: [1, 2] }], false)).toEqual({ lo: 0, hi: 2 });
  });

  it("a `set` changes nothing", () => {
    expect(shift({ lo: 10, hi: 60 }, 200, [{ op: "set", index: 30, value: 1 }])).toEqual({ lo: 10, hi: 60 });
  });

  it("collapses to an empty span when every item is removed", () => {
    expect(shift({ lo: 0, hi: 2 }, 2, [{ op: "popFront" }, { op: "popFront" }])).toEqual({ lo: 0, hi: 0 });
  });
});
