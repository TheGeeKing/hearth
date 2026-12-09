// Mirrors src-tauri/src/diff.rs: list changes sent by the Rust side.
import { reconcile, type StoreSetter } from "solid-js";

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

/**
 * Apply a batch of diffs to a Solid store array in one update.
 *
 * With `key` (the field that identifies an item), a changed or re-sent item is
 * merged into the one already there instead of replacing it: only the fields
 * that differ notify, and rows keep their identity. Without it, items are replaced.
 */
export function applyDiffs<T>(setList: StoreSetter<T[]>, diffs: ListDiff<T>[], key?: string) {
  const idOf = (item: T) => (item as Record<string, unknown> | undefined)?.[key!];
  setList(
    (list) => {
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
            if (key && idOf(list[d.index]) !== undefined && idOf(list[d.index]) === idOf(d.value)) {
              reconcile(d.value, key)(list[d.index]);
            }
            else list[d.index] = d.value;
            break;
          case "remove":
            list.splice(d.index, 1);
            break;
          case "truncate":
            list.length = d.length;
            break;
          case "reset":
            if (key) reconcile(d.values, key)(list);
            else list.splice(0, list.length, ...d.values);
            break;
        }
      }
    },
  );
}

/**
 * Apply diffs to a plain array and return the new one. For lists kept in a
 * signal instead of a store: items stay plain objects, with no reactive proxy
 * per item and field, which costs a lot of memory on long timelines.
 */
export function applyDiffsPlain<T>(list: T[], diffs: ListDiff<T>[]): T[] {
  const out = list.slice();
  for (const d of diffs) {
    switch (d.op) {
      case "append":
        for (const v of d.values) out.push(v);
        break;
      case "clear":
        out.length = 0;
        break;
      case "pushFront":
        out.unshift(d.value);
        break;
      case "pushBack":
        out.push(d.value);
        break;
      case "popFront":
        out.shift();
        break;
      case "popBack":
        out.pop();
        break;
      case "insert":
        out.splice(d.index, 0, d.value);
        break;
      case "set":
        out[d.index] = d.value;
        break;
      case "remove":
        out.splice(d.index, 1);
        break;
      case "truncate":
        out.length = d.length;
        break;
      case "reset":
        out.length = 0;
        for (const v of d.values) out.push(v);
        break;
    }
  }
  return out;
}
