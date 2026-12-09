import { describe, expect, it } from "vitest";
import { createRoot, createStore, flush } from "solid-js";
import { applyDiffs, applyDiffsPlain, type ListDiff } from "./listDiff";

const everyOp: ListDiff<number>[] = [
  { op: "append", values: [1, 2, 3] },
  { op: "pushFront", value: 0 },
  { op: "pushBack", value: 4 },
  { op: "insert", index: 2, value: 99 },
  { op: "set", index: 0, value: -1 },
  { op: "remove", index: 3 },
  { op: "popFront" },
  { op: "popBack" },
  { op: "truncate", length: 2 },
  { op: "reset", values: [7, 8, 9] },
];

function viaStore(initial: number[], diffs: ListDiff<number>[]) {
  // The store lives in a root; the write happens outside it, like a backend event would.
  let dispose!: () => void;
  const [list, setList] = createRoot((d) => {
    dispose = d;
    return createStore<number[]>(initial);
  });
  applyDiffs(setList, diffs);
  flush();
  const out = [...list];
  dispose();
  return out;
}

describe("applyDiffsPlain", () => {
  it("does not mutate its input", () => {
    const input = [1, 2, 3];
    applyDiffsPlain(input, [{ op: "clear" }]);
    expect(input).toEqual([1, 2, 3]);
  });

  it.each([
    [[{ op: "append", values: [4, 5] }], [1, 2, 3, 4, 5]],
    [[{ op: "pushFront", value: 0 }], [0, 1, 2, 3]],
    [[{ op: "pushBack", value: 4 }], [1, 2, 3, 4]],
    [[{ op: "popFront" }], [2, 3]],
    [[{ op: "popBack" }], [1, 2]],
    [[{ op: "insert", index: 1, value: 9 }], [1, 9, 2, 3]],
    [[{ op: "set", index: 2, value: 9 }], [1, 2, 9]],
    [[{ op: "remove", index: 1 }], [1, 3]],
    [[{ op: "truncate", length: 1 }], [1]],
    [[{ op: "reset", values: [5] }], [5]],
    [[{ op: "clear" }], []],
  ] as [ListDiff<number>[], number[]][])("applies %j", (diffs, expected) => {
    expect(applyDiffsPlain([1, 2, 3], diffs)).toEqual(expected);
  });

  it("applies a batch in order", () => {
    expect(
      applyDiffsPlain(
        [5],
        [
          { op: "pushFront", value: 4 },
          { op: "pushBack", value: 6 },
          { op: "remove", index: 1 },
        ],
      ),
    ).toEqual([4, 6]);
  });
});

describe("applyDiffs (store)", () => {
  it.each(everyOp.map((d) => [d.op, d] as const))("%s gives the same list as the plain version", (_name, diff) => {
    expect(viaStore([10, 20, 30], [diff])).toEqual(applyDiffsPlain([10, 20, 30], [diff]));
  });

  it("matches the plain version on a long random batch", () => {
    // Deterministic pseudo-random walk over every op, with valid indexes.
    let seed = 42;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    let model: number[] = [1, 2, 3, 4, 5];
    const diffs: ListDiff<number>[] = [];
    for (let i = 0; i < 300; i++) {
      const len = model.length;
      const ops: ListDiff<number>[] = [
        { op: "append", values: [rnd(100), rnd(100)] },
        { op: "pushFront", value: rnd(100) },
        { op: "pushBack", value: rnd(100) },
        { op: "insert", index: rnd(len + 1), value: rnd(100) },
      ];
      if (len > 0) {
        ops.push(
          { op: "popFront" },
          { op: "popBack" },
          { op: "set", index: rnd(len), value: rnd(100) },
          { op: "remove", index: rnd(len) },
          { op: "truncate", length: rnd(len + 1) },
        );
      }
      if (rnd(40) === 0) ops.push({ op: "reset", values: [rnd(100), rnd(100)] });
      const d = ops[rnd(ops.length)];
      diffs.push(d);
      model = applyDiffsPlain(model, [d]);
    }
    expect(viaStore([1, 2, 3, 4, 5], diffs)).toEqual(model);
  });

  it("is one update: an observer runs once for a whole batch", async () => {
    const { createEffect } = await import("solid-js");
    const runs: number[][] = [];
    let dispose!: () => void;
    const setList = createRoot((d) => {
      dispose = d;
      const [list, setList] = createStore<number[]>([1]);
      createEffect(
        () => [...list],
        (v) => {
          runs.push([...v]);
        },
      );
      return setList;
    });
    await new Promise((r) => setTimeout(r, 0));
    applyDiffs(setList, [
      { op: "pushBack", value: 2 },
      { op: "pushBack", value: 3 },
      { op: "popFront" },
    ]);
    await new Promise((r) => setTimeout(r, 0));
    dispose();
    expect(runs).toEqual([[1], [2, 3]]);
  });
});

describe("applyDiffs with a key", () => {
  type Room = { id: string; name: string; unread: number };
  const rooms = (): Room[] => [
    { id: "a", name: "A", unread: 0 },
    { id: "b", name: "B", unread: 0 },
  ];

  /** A store of rooms and the field reads that happened since the last check. */
  function watched() {
    let dispose!: () => void;
    const [list, setList] = createRoot((d) => {
      dispose = d;
      return createStore<Room[]>(rooms());
    });
    return { list, setList, dispose };
  }

  it("a reset with the same rooms keeps each room's identity and changes only what differs", async () => {
    const { list, setList, dispose } = watched();
    const a = list[0];
    const b = list[1];
    applyDiffs(setList, [{ op: "reset", values: [{ id: "a", name: "A", unread: 3 }, { id: "b", name: "B", unread: 0 }] }], "id");
    flush();
    expect(list[0]).toBe(a);
    expect(list[1]).toBe(b);
    expect(list.map((r) => r.unread)).toEqual([3, 0]);
    dispose();
  });

  it("a reset can still add, drop and reorder rooms", () => {
    const { list, setList, dispose } = watched();
    applyDiffs(setList, [{ op: "reset", values: [{ id: "c", name: "C", unread: 1 }, { id: "b", name: "B", unread: 0 }] }], "id");
    flush();
    expect(list.map((r) => r.id)).toEqual(["c", "b"]);
    dispose();
  });

  it("a set of the same room updates it in place; a set of another room replaces it", () => {
    const { list, setList, dispose } = watched();
    const a = list[0];
    applyDiffs(setList, [{ op: "set", index: 0, value: { id: "a", name: "A!", unread: 0 } }], "id");
    flush();
    expect(list[0]).toBe(a);
    expect(list[0].name).toBe("A!");
    applyDiffs(setList, [{ op: "set", index: 0, value: { id: "z", name: "Z", unread: 0 } }], "id");
    flush();
    expect(list[0].id).toBe("z");
    dispose();
  });

  it("an observer of one room's field does not re-run when another room changes", async () => {
    const { list, setList, dispose } = watched();
    const { createEffect } = await import("solid-js");
    const seen: number[] = [];
    createRoot(() =>
      createEffect(
        () => list[0].unread,
        (v) => {
          seen.push(v);
        },
      ),
    );
    await new Promise((r) => setTimeout(r, 0));
    applyDiffs(setList, [{ op: "reset", values: [{ id: "a", name: "A", unread: 0 }, { id: "b", name: "B", unread: 9 }] }], "id");
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([0]);
    dispose();
  });
});
