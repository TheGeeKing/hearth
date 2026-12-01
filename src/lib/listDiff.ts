// Mirrors src-tauri/src/diff.rs: list changes sent by the Rust side.
import { produce, type SetStoreFunction } from "solid-js/store";

export type ListDiff<T> =
  | { op: "append"; values: T[] }
  | { op: "clear" }
  | { op: "pushFront"; value: T }
  | { op: "pushBack"; value: T }
  | { op: "popFront" }
  | { op: "popBack" }
  | { op: "insert"; index: number; value: T }
  | { op: "set"; index: number; value: T }
  | { op: "remove"; index: number }
  | { op: "truncate"; length: number }
  | { op: "reset"; values: T[] };

/** Apply a batch of diffs to a Solid store array in one update. */
export function applyDiffs<T>(setList: SetStoreFunction<T[]>, diffs: ListDiff<T>[]) {
  setList(
    produce((list) => {
      for (const d of diffs) {
        switch (d.op) {
          case "append":
            list.push(...d.values);
            break;
          case "clear":
            list.length = 0;
            break;
          case "pushFront":
            list.unshift(d.value);
            break;
          case "pushBack":
            list.push(d.value);
            break;
          case "popFront":
            list.shift();
            break;
          case "popBack":
            list.pop();
            break;
          case "insert":
            list.splice(d.index, 0, d.value);
            break;
          case "set":
            list[d.index] = d.value;
            break;
          case "remove":
            list.splice(d.index, 1);
            break;
          case "truncate":
            list.length = d.length;
            break;
          case "reset":
            list.splice(0, list.length, ...d.values);
            break;
        }
      }
    }),
  );
}
